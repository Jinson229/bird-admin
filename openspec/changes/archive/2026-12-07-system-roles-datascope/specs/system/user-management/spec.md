# Spec Delta

## MODIFIED Requirements

### Requirement: 管理员分页列表查询、筛选与稳定排序
系统 MUST 提供需权限码 `system:user:list` 的 `GET /api/v1/system/users` 分页接口，强制接入 5 档 `DataScopeGuard::applyToQuery()` 数据范围过滤，支持 `username`/`nickname`、`status`、`dept_id`（默认含子树，`include_children=0` 仅查本部门）与 `role_id` 筛选及白名单排序，批量补齐 `dept_name`，并以最多两次固定 SQL 装配 `role_ids` 与 `roles`（零 N+1），返回 `{ items, total, page, page_size }` 与 `X-Request-Id`。

#### Scenario: 默认分页、脱敏序列化与稳定排序查询管理员列表
- **WHEN** 具备 `system:user:list` 权限的管理员未传分页参数请求 `GET /api/v1/system/users`，或传入合法筛选条件与白名单 `sort_by`/`sort_dir`
- **THEN** 系统返回 HTTP 200 与 `{ code: 0, msg, data: { items, total, page: 1, page_size: 20 } }` 及响应头 `X-Request-Id`
- **AND** 排序追加主键 `id` 次级兜底防翻页漂移，每条记录不含 `password_hash`，包含 `dept_id`/`dept_name`、`role_ids` 与批量装配的 `roles` 摘要数组，`last_login_at`/`created_at`/`updated_at` 格式化为 ISO 8601

#### Scenario: 按 5 档数据权限与角色筛选返回受控范围内的管理员列表
- **WHEN** 仅具备「本部门及以下」「仅本部门」「仅本人」或「自定义部门」数据权限的普通管理员请求 `GET /api/v1/system/users`（或附带 `role_id` 筛选）
- **THEN** 列表严格限制在当前操作者的授权部门范围或本人之内，无权部门的其他管理员绝不泄露；非法 `role_id`（如 `0`、`"abc"`）返回 HTTP 422

#### Scenario: 按部门筛选支持默认包含子孙部门或仅查本部门
- **WHEN** 请求传入合法正整数 `dept_id`（默认包含子树，或传入 `include_children=0` 仅查直属本部门）
- **THEN** 系统依据 `sys_dept.ancestors` 一次解析目标子树部门 ID 集合并与操作者数据权限取交集筛选；非法 `dept_id` 或非法 `include_children` 返回 HTTP 422

#### Scenario: 筛选条件含通配符或无匹配记录时安全返回结果
- **WHEN** 传入包含 `%`、`_` 的 `username`/`nickname` 关键字或未命中任何记录的筛选条件
- **THEN** 通配符按字面字符转义匹配不扩大查询范围，无匹配时返回 HTTP 200 与 `{ items: [], total: 0, page, page_size }`

#### Scenario: 分页或排序参数越界与非法返回 HTTP 422
- **WHEN** 请求传入 `page_size > 100`、`page_size < 1`、`page < 1`、非整数分页参数（如 `"abc"`、`"1.5"`）或不在白名单内的 `sort_by`/`sort_dir`
- **THEN** 系统返回 HTTP 422、字段级 `errors` 明细及响应头 `X-Request-Id`

#### Scenario: 未认证或缺少列表权限码被拒绝
- **WHEN** 未携带有效令牌或缺少 `system:user:list` 权限码的请求访问 `GET /api/v1/system/users`
- **THEN** 未认证返回 HTTP 401，已认证无权返回 HTTP 403，且均携带响应头 `X-Request-Id`

### Requirement: 管理员详情查询与创建
系统 MUST 提供 `GET /api/v1/system/users/{id}`（`system:user:view`，强制单条 `DataScopeGuard::assertOwnerOrScope` 校验）与 `POST /api/v1/system/users`（`system:user:create`，强制 `DataScopeGuard::assertDeptAllowed` 目标部门范围校验与非超管角色分配防提权校验），遵守统一锁序 `sys_dept → sys_menu → sys_role → sys_user → sys_rbac_meta`（非超管防提权时共享锁菜单）校验并写入可选 `dept_id` 与可选 `role_ids` 数组（支持 64 位字符串 ID）。

#### Scenario: 查询存在的管理员详情成功
- **WHEN** 具备 `system:user:view` 权限且在数据权限范围内的管理员请求 `GET /api/v1/system/users/{id}` 且目标存在
- **THEN** 系统返回 HTTP 200、脱敏且完成 ISO 8601、类型规范化、`dept_name` 及 `role_ids`/`roles` 补齐的完整管理员资料与响应头 `X-Request-Id`（越出数据范围返回 HTTP 403）

#### Scenario: 查询不存在的管理员返回 HTTP 404
- **WHEN** 请求不存在的管理员 ID
- **THEN** 系统返回 HTTP 404 统一错误信封及响应头 `X-Request-Id`

#### Scenario: 创建管理员成功并强制白名单写入
- **WHEN** 具备 `system:user:create` 权限的管理员提交合法创建参数（含合法 `dept_id` 与启用态、未超权 `role_ids`，即使请求体夹带 `is_super_admin: true`）
- **THEN** 系统按 `sys_dept FOR SHARE → sys_menu FOR SHARE（非超管）→ sys_role FOR SHARE → sys_user → sys_rbac_meta` 锁协议完成写入、同步建立 `sys_user_role` 关联并递增 `rbac_version`，返回 HTTP 200 及 `dept_name`/`role_ids`/`roles`

#### Scenario: 用户名冲突或参数非法分别返回 HTTP 409 与 HTTP 422
- **WHEN** 创建时 `username` 冲突或绑定禁用部门/禁用角色，或必填项缺失/目标部门或角色不存在/字段非法
- **THEN** 用户名冲突或绑定禁用部门/角色返回 HTTP 409；字段校验失败或目标部门/角色不存在返回 HTTP 422 与字段级 `errors` 明细

#### Scenario: 非超管越权分配部门或超集角色返回 HTTP 403
- **WHEN** 非超级管理员在创建管理员时指定超出自身数据范围的目标 `dept_id`（含非 `ALL` 数据范围置空 `dept_id`），或分配包含超出自身权限码/数据范围的角色
- **THEN** 系统拦截请求并返回 HTTP 403 统一错误信封，数据库不发生写入

### Requirement: 管理员编辑、重置密码、强制下线与受保护硬删
系统 MUST 提供编辑（`PUT /api/v1/system/users/{id}`，`system:user:update`，校验必填 `nickname` 与 `status`、可选 `dept_id` 与 `role_ids` 未传保持原值/传 `[]` 清空/原禁用部门或角色未变动允许保存其他资料）、重置密码（`PUT /api/v1/system/users/{id}/password`）、强制下线（`POST /api/v1/system/users/{id}/kick`）与硬删（`DELETE /api/v1/system/users/{id}`，同步清理 `sys_user_role`）；全部单条写操作 MUST 校验 `DataScopeGuard` 与非超管防提权（禁止非超管修改自身角色或授予超集角色）。

#### Scenario: 编辑资料与禁用账号并强一致吊销全部会话
- **WHEN** 具备 `system:user:update` 权限且在数据范围内的管理员更新目标账号资料、变更/清空 `dept_id` 或 `role_ids` 或将 `status` 切换为禁用（`0`）
- **THEN** 系统在统一锁协议下校验新部门/新角色存在（422）、启用（409）且未越出操作者数据范围与权限子集（403；非超管修改自身 `role_ids` 返回 403），更新并递增 `rbac_version` 返回最新 `dept_name`/`role_ids`/`roles`
- **AND** 若切换为禁用状态，系统在事务内递增 `session_version` 并在响应前同步清理目标账号全部活跃令牌与权限缓存，使目标后续请求立即返回 HTTP 401

#### Scenario: 重置密码、强制下线或硬删除立即失效目标全部会话
- **WHEN** 具备对应权限且在数据范围内的管理员为目标账号重置合法 `new_password`、触发强制下线或删除另一名普通管理员（越出数据范围返回 HTTP 403）
- **THEN** 系统在数据库事务内更新密码哈希并递增 `session_version`（删除时同步清理 `sys_user_role` 并递增 `rbac_version`），事务提交后同步清理全部活跃令牌与权限缓存并返回 HTTP 200

#### Scenario: 数据库已提交但同步会话清理遇存储故障返回 HTTP 503
- **WHEN** 禁用、重置密码、强制下线或删除已在数据库提交，但随后的同步 Redis 会话清理因存储不可用失败
- **THEN** 系统记录含 `X-Request-Id` 的错误日志并返回 HTTP 503 统一错误信封（不静默返回 HTTP 200），且存储恢复后因 `session_version` 已变化或记录已删除，旧令牌无法复活

#### Scenario: 缺少对应操作权限码返回 HTTP 403
- **WHEN** 已认证用户未持有对应接口权限码发起编辑、重置密码、强制下线或删除操作
- **THEN** 系统拒绝执行并返回 HTTP 403 统一错误信封及响应头 `X-Request-Id`

#### Scenario: 换部门重新检查保留角色且敏感操作保护高权账号
- **WHEN** 非超管改变本人或其他用户 dept_id 并保留角色，或对高权普通账号重置密码、强退、删除、改状态/角色
- **THEN** 锁定当前用户和相关角色，按最终部门检查保留启用角色，并检查目标当前启用角色的声明功能权限（含暂被菜单停用截断的潜在授权）与实际数据范围完全被操作者覆盖，超出返回 403；并发角色集合变动返回 409；本人 reset/kick 允许但禁用/删除本人仍返回 409

#### Scenario: 重置密码与强退在锁内检查当前归属
- **WHEN** 目标归属并发变化与 reset/kick 交错
- **THEN** 检查在用户行锁内执行；迁移先提交则按新归属拒绝越权，reset/kick 先锁则迁移等待，不发生检查后范围外更新

### Requirement: 前端登录页与管理员管理交互体验
前端 `system` 模块 MUST 基于标准管理后台组件范式提供独立的登录页面、修改个人密码弹窗以及管理员账号管理页面（消费 `/api/v1/system/depts/options` 与 `/api/v1/system/roles/options` 提供部门/角色筛选、所属部门与角色徽章列、新建/编辑部门单选与多角色勾选，保留已禁用原部门/原角色展示项并以 64 位字符串 ID 提交），完整覆盖状态视图、权限显隐、Schema 校验与 422 回填、竞态保护与 `useMutation` 防重锁。

#### Scenario: 登录页校验、错误提示、防重提交与安全回跳
- **WHEN** 用户在 `/login` 输入账号密码并提交登录表单
- **THEN** 提交过程中按钮锁定防重复提交；登录成功后经显式映射保存会话并跳转回安全相对 `redirect` 路径（无或非法则进入首页）；密码错误 401、限流 429、服务不可用 503 或 422 字段校验错误在表单内明确提示

#### Scenario: 管理员列表呈现完整状态与请求竞态保护
- **WHEN** 管理员访问 `/system/users` 并在加载中、无筛选结果、接口报错或快速连续切换部门/角色/关键词筛选条件、排序与页码时
- **THEN** 界面分别正确展示标准加载态、空态、可重试错误态，列表正确展示所属部门与绑定角色徽章，分页控件正确翻页；后发出的查询取消或覆盖过期查询响应，避免旧数据覆盖新结果

#### Scenario: 按钮级权限控制与高危操作防重确认
- **WHEN** 当前用户仅具备部分权限或通过行级操作菜单触发编辑（含选择/清空部门与多角色勾选、保留已禁用原部门或原角色保存其他字段）、禁用/启用、重置密码、强制下线、删除及新建操作
- **THEN** 未授权操作入口与行内菜单项不渲染；删除、强制下线与禁用/启用通过高危确认弹窗进行二次确认；所有写操作提交期间锁定按钮并阻断关闭弹窗，422 字段错误回填、403/409 错误清晰提示，操作成功后展示非阻塞成功提示并刷新列表

