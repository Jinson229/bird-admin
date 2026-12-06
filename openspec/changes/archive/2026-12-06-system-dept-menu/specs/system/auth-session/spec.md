# Spec Delta

## MODIFIED Requirements

### Requirement: 管理员账号密码登录与并发会话版本保护
系统 MUST 提供显式公开的 `POST /api/v1/auth/login` 接口校验 `username`（必填字符串，去首尾空格并忽略大小写规范化）与 `password`（必填字符串），核验启用态账号及密码后在数据库条件更新 `last_login_at`/`last_login_ip`（校验 `status = 1` 且 `session_version` 未变化）成功后再签发 Bearer Token 并返回含完整节点结构的可见树形 `menus` 与 `dept_name` 的统一用户载荷，防止与改密或禁用并发导致旧密码签出有效令牌。

#### Scenario: 使用正确凭证登录成功并返回统一用户契约
- **WHEN** 客户端向 `POST /api/v1/auth/login` 提交有效且启用状态的 `username`（忽略大小写）与 `password`
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data }` 及响应头 `X-Request-Id`，其中 `data` 包含 `access_token`、`token_type: "Bearer"`、`expires_in` 与脱敏后的 `user` 对象
- **AND** `data.user` 与 `GET /api/v1/auth/me` 返回一致字段结构（含布尔型 `is_super_admin`、`dept_id`、`dept_name`（无部门为 `null`）、`permissions` 数组、过滤排序后的树形 `menus` 数组——每节点含 `id`、`code`、`type`（`1`/`2`）、`title`、`icon`、`route_path`、`permission_code`、`sort` 与 `children`——以及带 `+08:00` 的 ISO 8601 `last_login_at`，不含 `password_hash`）

#### Scenario: 缺少必填参数或参数类型错误返回 HTTP 422
- **WHEN** 客户端提交空的 `username` 或 `password`，或字段类型非法
- **THEN** 系统返回 HTTP 422 与字段级 `errors` 明细及响应头 `X-Request-Id`

#### Scenario: 用户名不存在、密码错误或账号已禁用返回 HTTP 401
- **WHEN** 客户端提交不存在的用户名、错误密码或已禁用账号的凭证
- **THEN** 系统返回 HTTP 401 与统一错误信封（不区分暴露账号不存在与密码错误），并原子递增对应 `username + 客户端 IP` 失败计数

#### Scenario: 旧密码核验后并发改密或禁用拒绝签发令牌
- **WHEN** 登录请求完成密码核验后、在签发令牌前，该账号因并发修改密码、重置密码、强制下线或禁用导致 `session_version` 递增或状态失效
- **THEN** 条件更新命中 0 行，系统拒绝签发令牌并返回 HTTP 401

### Requirement: 当前会话查询与单端退出登录
系统 MUST 提供仅需登录即可访问的 `GET /api/v1/auth/me` 与 `POST /api/v1/auth/logout` 接口，分别返回与登录接口一致的脱敏当前用户信息、归属部门名称、权限集合及当前可见导航菜单树（自顶向下遇禁用或隐藏父目录即截断整棵子树，过滤按钮并自底向上裁剪空壳目录，按 `sort ASC, id ASC` 排序），以及精准吊销当前设备令牌而不影响同账号其他在线设备。

#### Scenario: 已登录用户查询当前会话信息
- **WHEN** 已认证客户端携带有效 Bearer Token 请求 `GET /api/v1/auth/me`
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data }` 与响应头 `X-Request-Id`，其中 `data` 包含 `id`、`username`、`nickname`、`email`、`phone`、`dept_id`、`dept_name`、`status`、布尔型 `is_super_admin`、`permissions` 数组、完整节点结构（`id`/`code`/`type`/`title`/`icon`/`route_path`/`permission_code`/`sort`/`children`）的树形 `menus` 数组与带 `+08:00` 的 ISO 8601 `last_login_at`（无则 `null`），不含 `password_hash`

#### Scenario: 父目录禁用或隐藏时截断整棵子树并自动裁剪空壳目录
- **WHEN** `sys_menu` 中存在禁用目录（`status = 0`）、隐藏目录/菜单（`visible = 0`）、按钮节点（`type = 3`）或目录下已无任何当前用户有权且可见的页面菜单时，用户请求 `GET /api/v1/auth/me`
- **THEN** 禁用或隐藏的父目录连同其下全部启用可见子目录/子菜单一起被截断不予提升暴露；返回的 `menus` 树仅包含启用可见目录与当前用户有权的页面菜单（不含按钮与空壳目录，全部无可见菜单时返回空数组 `[]`）

#### Scenario: 退出登录仅失效当前设备会话
- **WHEN** 同一账号拥有设备 A 与设备 B 两个有效令牌，且设备 A 调用 `POST /api/v1/auth/logout`
- **THEN** 系统返回 HTTP 200 并移除设备 A 令牌及其索引成员，设备 A 后续请求返回 HTTP 401，设备 B 仍保持有效

#### Scenario: 未认证访问会话接口返回 HTTP 401
- **WHEN** 未携带有效令牌的客户端请求 `GET /api/v1/auth/me` 或 `POST /api/v1/auth/logout`
- **THEN** 系统返回 HTTP 401 统一错误信封及响应头 `X-Request-Id`
