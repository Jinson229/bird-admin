# system/role-management Delta Specification

## MODIFIED Requirements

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
