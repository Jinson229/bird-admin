# system/role-management Specification

## Purpose

定义管理后台角色的持久化与授权关联模型、分页列表与启用选项查询、菜单权限与 5 档数据权限配置、全局 RBAC 版本强一致解析、非超管防权限提升护栏、跨模块批量查询门面及前端角色管理交互行为。

## Requirements

### Requirement: 角色与授权关联表契约及全局 RBAC 版本维护
系统 MUST 通过迁移维护 `sys_role`（含 `id`、`code` 唯一不可变、`name`、`data_scope` `1..5` 默认 `4`、`sort`、`status`、`remark`、`created_at`、`updated_at`）、`sys_user_role`、`sys_role_menu`、`sys_role_dept` 与单行全局版本表 `sys_rbac_meta`（`id = 1`, `rbac_version >= 1`），凡角色、用户角色/部门、菜单权限/状态或部门树变更均在同一数据库写事务内原子递增 `rbac_version`。

#### Scenario: 迁移创建五张 RBAC 表并初始化全局版本行
- **WHEN** 执行 `php webman db:migrate` 与按目标回滚
- **THEN** 迁移创建含唯一索引与辅助关联索引的五张表并写入 `sys_rbac_meta (id=1, rbac_version=1)` 初始行，回滚后五张表被干净移除

#### Scenario: 任意权限拓扑变更原子递增全局 rbac_version
- **WHEN** 在写事务中变更角色权限/数据范围/状态、用户角色或部门、菜单权限/状态或部门树结构/状态
- **THEN** 同一事务提交时 `sys_rbac_meta.rbac_version` 严格递增 `1`，事务回滚时版本号保持不变

### Requirement: 角色分页列表查询与仅需认证的启用角色选项接口
系统 MUST 提供需权限码 `system:role:list` 的标准分页接口 `GET /api/v1/system/roles`（支持 `code`/`name` 转义通配符模糊匹配、`status` `0`/`1` 与 `data_scope` `1..5` 精确筛选，白名单排序 `id`/`sort`/`code`/`status`/`created_at` 并追加主键 `id` 兜底，严格遵循分页 `1..100` 422 校验），以及仅需登录态的 `GET /api/v1/system/roles/options` 返回启用态最小角色列表（`id`、`code`、`name`、`data_scope`）。

#### Scenario: 默认分页、筛选、空列表与稳定排序查询角色列表
- **WHEN** 具备 `system:role:list` 权限的管理员请求 `GET /api/v1/system/roles`（默认分页、含通配符筛选或无匹配条件）
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data: { items, total, page, page_size } }` 与响应头 `X-Request-Id`；通配符安全转义，无匹配返回 `{ items: [], total: 0, page, page_size }`，排序以主键 `id` 稳定兜底

#### Scenario: 分页参数越界、非整数或非法筛选/排序参数返回 HTTP 422
- **WHEN** 请求传入 `page_size > 100`、`page_size < 1`、`page < 1`、非整数分页参数、非法 `status`/`data_scope` 或非白名单 `sort_by`/`sort_dir`
- **THEN** 系统返回 HTTP 422、字段级 `errors` 明细及响应头 `X-Request-Id`

#### Scenario: 已登录但无角色管理权限的用户获取启用态角色下拉选项
- **WHEN** 已登录但未持有 `system:role:list` 的管理员请求 `GET /api/v1/system/roles/options`（或未认证请求任意角色接口）
- **THEN** 已登录用户获得 HTTP 200 与仅含启用态角色的脱敏最小数组（不含禁用角色）；未认证返回 HTTP 401，无权访问分页列表返回 HTTP 403

### Requirement: 角色详情、创建、编辑授权与受保护硬删除
系统 MUST 提供 `GET /api/v1/system/roles/{id}`（`system:role:view`，含已绑定 `menu_ids` 与 `dept_ids`）、`POST /api/v1/system/roles`（`system:role:create`）、`PUT /api/v1/system/roles/{id}`（`system:role:update`）与 `DELETE /api/v1/system/roles/{id}`（`system:role:delete`），遵守全局锁顺序 `sys_dept → sys_menu → sys_role → sys_user → sys_rbac_meta` 校验字段、存在性与有用户绑定禁删护栏。

#### Scenario: 创建与编辑角色绑定菜单权限及 5 档数据权限
- **WHEN** 具备对应权限的管理员提交合法角色参数（`code` 创建必填 `^[a-z0-9_-]{2,64}$` 小写唯一且编辑不可修改、`name` 1..64、`data_scope` `1..5` 默认 `4`、`sort` 0..99999、`status` `0`/`1`、`remark` <=255、`menu_ids` 与 `dept_ids` 支持 64 位十进制字符串 ID 数组）
- **THEN** 合法提交写入 `sys_role` 与关联表并递增 `rbac_version` 返回 HTTP 200（`data_scope != 5` 时自动清空 `sys_role_dept`；`data_scope == 5` 时要求至少 1 个有效 `dept_id`）
- **AND** `code` 重复返回 HTTP 409；编辑变更 `code`、存在不存在的 `menu_id`/`dept_id`、创建或切入 `data_scope = 5` 时最终 `dept_ids` 为空 或字段非法返回 HTTP 422；目标不存在返回 HTTP 404

#### Scenario: 删除未绑定管理员的角色清理关联并禁止删除已分配角色
- **WHEN** 管理员删除未被任何 `sys_user_role` 引用的角色，或尝试删除仍被管理员绑定的角色（含双连接并发绑定该角色）
- **THEN** 未绑定角色在事务锁内清理 `sys_role_menu`/`sys_role_dept` 后硬删并递增 `rbac_version` 返回 HTTP 200；仍被引用（或并发先绑定）返回 HTTP 409 绝不产生悬空 `role_id`

#### Scenario: 省略与清空授权集合的语义
- **WHEN** 编辑既有 CUSTOM 角色省略 dept_ids，或提交 null/[]，或创建/切入 CUSTOM
- **THEN** 既有 CUSTOM 省略保留；CUSTOM 最终集合为空返回 422；非 CUSTOM 清空部门关联；menu_ids 编辑省略保留、创建省略默认空，null/[] 显式清空

### Requirement: 非超管防权限提升与高权角色保护护栏
非超级管理员在创建、编辑、禁用或删除角色时，MUST 受自身功能权限集合与数据范围子集约束，严禁通过创建或修改角色授予超出自身权限的菜单权限或数据范围，也严禁操作已包含超集权限的既有角色。

#### Scenario: 非超管尝试授予超出自身权限码或数据范围的权限返回 HTTP 403
- **WHEN** 非超级管理员在创建或编辑角色时勾选含自身未持有权限码的 `menu_id`，或尝试设置 `data_scope = 1 (ALL)`（自身非 `ALL`），或在 `data_scope = 5 (CUSTOM)` 中勾选超出自身 `dept_ids` 的部门
- **THEN** 系统在事务内拒绝操作并返回 HTTP 403 统一错误信封，数据库不发生任何变更

#### Scenario: 非超管尝试编辑、禁用或删除包含超集权限的既有角色返回 HTTP 403
- **WHEN** 某既有角色包含当前非超管操作者自身不具备的功能权限码或更广数据范围，该非超管尝试编辑或删除此角色
- **THEN** 系统拦截操作并返回 HTTP 403 统一错误信封

#### Scenario: 共享角色授权按全部绑定用户实际范围检查
- **WHEN** 非超管编辑或启用共享角色，角色已绑定范围外部门用户
- **THEN** 锁内按全部绑定用户当前部门校验旧授权和新授权，实际范围超过操作者则 403，版本和关联不变；并发绑定与角色修改按角色锁串行

### Requirement: 跨模块角色批量查询契约
`system` 模块 MUST 对外暴露显式 `RoleApi` 薄门面，提供按角色 ID 集合单次查询角色摘要（`findByIds`）及按管理员 ID 集合最多两次固定查询批量装配已绑定角色摘要映射（`findRoleSummariesByUserIds`），防止列表页跨模块 N+1 查询。

#### Scenario: 批量按角色 ID 或用户 ID 集合查询并自动去重短路
- **WHEN** 调用方传入含重复或不存在 ID 的数组调用 `RoleApi::findByIds()` 或 `RoleApi::findRoleSummariesByUserIds()`
- **THEN** 空数组短路不查库，非空输入 `findByIds` 单次 SQL、`findRoleSummariesByUserIds` 最多两次固定 SQL，返回以目标 ID 为键的脱敏角色摘要映射

### Requirement: 前端角色管理页面与树形授权勾选交互
前端 `system` 模块 MUST 提供 `/system/roles` 角色管理页面（基于标准 shadcn/ui Base UI 原语与外层 `useMutation` + `Dialog` 锁关闭模式），完整覆盖分页列表、筛选排序、加载/空/错/无权态、按钮级权限显隐、新建/编辑角色弹窗（菜单权限树勾选、5 档数据范围联动自定义部门树勾选、64 位字符串 ID 保真与 422/403/409 错误提示）、确认删除及保存后缓存与导航刷新。语言切换与授权选项加载/失败/重试期间 MUST 保留同一表单编辑实例及全部草稿，当前语言选项未就绪时 MUST 禁止保存。

#### Scenario: 角色管理页完整状态、权限显隐、5 档联动授权表单与防重提交
- **WHEN** 管理员访问 `/system/roles` 执行分页筛选、新建/编辑角色勾选菜单树与自定义部门树或确认删除角色
- **THEN** 未授权按钮不渲染；`data_scope` 切换为 `5（自定义部门）` 时联动展示部门树勾选器，编辑禁改 `code` 且所有 ID 以十进制字符串提交不丢精度；提交期间锁定按钮与关闭入口防重提交，422 字段回填、403/409 清晰提示，成功后刷新列表、失效角色选项/用户缓存并刷新当前会话权限

#### Scenario: 新建角色切语言期间授权选项加载失败与重试保留草稿
- **WHEN** 管理员在新建角色弹窗填写字段、勾选菜单权限并选择自定义部门范围及部门，切到未缓存的英文语言后授权选项进入加载、失败并重试
- **THEN** 同一表单实例保留字段值、`menu_ids`、`dept_ids`、`data_scope`、dirty/touched 与既有字段错误，授权树区域显示加载或错误/重试，不清空或按暂时空选项裁剪勾选
- **AND** 当前语言选项加载中或失败时保存禁用，重试成功后树标题更新为英文且原勾选保留；节点可勾选资格与权限约束继续生效

#### Scenario: 编辑角色切语言不重新初始化详情或破坏提交锁
- **WHEN** 角色详情已加载，管理员修改角色字段与菜单/部门勾选后切语言，选项响应或重试随后到达，或表单当前正在提交
- **THEN** 语言切换、选项状态变化或查询更新时间变化均不导致表单重新挂载或用详情默认值覆盖编辑草稿，初始详情加载/失败仍提供既有提示
- **AND** 提交期间保持按钮与关闭锁；非提交时已有客户端错误可按语言重校验，但服务端字段错误不被误改写，当前语言授权选项未就绪时仍禁止保存

### Requirement: 角色授权菜单最小选项接口
系统 MUST 提供 `GET /api/v1/system/roles/grant-options`，要求认证及 role:create 或 role:update，返回最小菜单树（id/title/display_title/permission_code/route_path/selectable/children），其中 `title` 保留数据库原始标题，`display_title` 按当前请求语言执行内置菜单方案 A1 标题解析（未手工改名的内置菜单返回当前语言译文，手工改名或自定义菜单保留原值），过滤未持有的权限码并保留不可勾选的必要祖先；不依赖 menu:list。

#### Scenario: 授权选项不依赖菜单列表权限并阻止失败时保存
- **WHEN** 仅持有 role:create 或 role:update 的用户请求 `GET /api/v1/system/roles/grant-options`，或前端选项加载失败
- **THEN** 已认证且拥有上述任一权限获得 HTTP 200 的最小菜单树；无权限返回 403、未认证返回 401；选项失败显示错误与重试，加载期间及失败时不允许提交，编辑按钮同时要求 role:view 与 role:update

#### Scenario: 角色授权菜单树按请求语言输出 display_title 且前端随语言切换实时更新
- **WHEN** 仅持有 `system:role:create` 或 `system:role:update`（不含 `system:menu:list`）的管理员携带 `Accept-Language: en-US` 请求 `GET /api/v1/system/roles/grant-options`，或在角色弹窗打开/加载期间切换界面语言
- **THEN** 后端对未手工改名的内置菜单返回对应英文 `display_title`（同时保留原库 `title`），对运维手工改名或自定义菜单保持原值输出
- **AND** 前端角色授权树勾选组件优先展示 `display_title`（缺失时回退 `title`），并随当前语言变更拉取对应语言授权树而不复用旧语言在途请求
