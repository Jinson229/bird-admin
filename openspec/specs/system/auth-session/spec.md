# system/auth-session Specification

## Purpose

定义管理后台管理员账号的认证与有状态会话契约，覆盖账号密码登录、独立锁定期原子限流与客户端 IP 安全获取、基于持久化会话版本与双层缓存的多端并发会话及滑动续期、登出、当前会话查询、个人密码修改强一致吊销以及非阻断认证事件契约。

## Requirements

### Requirement: 管理员账号密码登录与并发会话版本保护
系统 MUST 提供显式公开的 `POST /api/v1/auth/login` 接口校验 `username`（必填字符串，去首尾空格并忽略大小写规范化）与 `password`（必填字符串），核验启用态账号及密码后在数据库条件更新 `last_login_at`/`last_login_ip`（校验 `status = 1` 且 `session_version` 未变化）成功后再签发 Bearer Token，并基于当前全局 `rbac_version` 解析真实 `permissions`、`data_scope`、树形 `menus` 与 `dept_name` 写入缓存并返回统一用户载荷。

#### Scenario: 使用正确凭证登录成功并返回统一用户契约
- **WHEN** 客户端向 `POST /api/v1/auth/login` 提交有效且启用状态的 `username`（忽略大小写）与 `password`
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data }` 及响应头 `X-Request-Id`，其中 `data` 包含 `access_token`、`token_type: "Bearer"`、`expires_in` 与脱敏后的 `user` 对象
- **AND** `data.user` 与 `GET /api/v1/auth/me` 返回一致字段结构（含布尔型 `is_super_admin`、`dept_id`、`dept_name`、真实解析的 `permissions` 数组、`data_scope` 对象 `{ all, self_only, dept_ids }`、按真实权限裁剪排序的树形 `menus` 数组以及 ISO 8601 `last_login_at`，不含 `password_hash`）

#### Scenario: 缺少必填参数或参数类型错误返回 HTTP 422
- **WHEN** 客户端提交空的 `username` 或 `password`，或字段类型非法
- **THEN** 系统返回 HTTP 422 与字段级 `errors` 明细及响应头 `X-Request-Id`

#### Scenario: 用户名不存在、密码错误或账号已禁用返回 HTTP 401
- **WHEN** 客户端提交不存在的用户名、错误密码或已禁用账号的凭证
- **THEN** 系统返回 HTTP 401 与统一错误信封（不区分暴露账号不存在与密码错误），并原子递增对应 `username + 客户端 IP` 失败计数

#### Scenario: 旧密码核验后并发改密或禁用拒绝签发令牌
- **WHEN** 登录请求完成密码核验后、在签发令牌前，该账号因并发修改密码、重置密码、强制下线或禁用导致 `session_version` 递增或状态失效
- **THEN** 条件更新命中 0 行，系统拒绝签发令牌并返回 HTTP 401

### Requirement: 独立锁定期登录限流与客户端 IP 安全获取
系统 MUST 对登录失败按规范化 `username` 与安全模式解析的客户端 IP 实施原子限流：15 分钟计数窗口内连续失败达到 5 次时，MUST 从第 5 次失败时刻起设置独立的 15 分钟锁定期（不得沿用快到期的计数窗口 TTL 提前解锁）；公网直连请求 MUST 忽略伪造代理转发头，仅当直连来源为内网反代时才读取转发头中的客户端 IP。

#### Scenario: 第五次失败触发完整 15 分钟独立锁定并返回 HTTP 429
- **WHEN** 同一 `username + 客户端 IP` 在 15 分钟窗口内累计第 5 次登录失败（即使发生在计数窗口末尾）后再次尝试登录
- **THEN** 系统原子写入独立锁定状态并从第 5 次失败起锁定完整 15 分钟，锁定期内直接返回 HTTP 429 与统一错误信封及响应头 `X-Request-Id` 且不执行密码核验

#### Scenario: 公网直连伪造转发头无法绕过限流且内网反代正确提取客户端 IP
- **WHEN** 公网直连客户端携带伪造的 `X-Forwarded-For` 请求头反复尝试登录，或请求经内网反向代理携带真实转发头抵达服务
- **THEN** 公网直连时系统忽略伪造转发头并始终按直连来源 IP 计数与锁定；内网反代转发时正确提取转发头中的客户端 IP

### Requirement: 持久化会话版本鉴权、多端登录与索引同步续期
系统 MUST 对受保护接口校验 `Authorization: Bearer <token>`，服务端仅存令牌哈希并同时核对持久化 `session_version`、账号启用状态与全局 `rbac_version`（缓存版本不一致时自动从数据库回源重算真实 `permissions` 与 5 档 `data_scope` 并集，不踢人且免疫旧权限缓存滞留）；支持同账号多端在线与索引同步滑动续期。

#### Scenario: 有效令牌通过鉴权并同步续期会话与索引
- **WHEN** 客户端携带有效且 `session_version` 匹配的 Bearer Token 访问受保护接口，且该令牌剩余有效期低于 12 小时
- **THEN** 系统将对应管理员身份、与当前 `rbac_version` 一致的真实权限集合与 5 档数据范围绑定到请求上下文放行，并将令牌与活跃会话索引同步续期至 24 小时

#### Scenario: 角色、菜单或部门变更递增 rbac_version 后在线会话在提交后下一请求生效
- **WHEN** 某普通管理员处于在线状态，此时管理员修改其绑定角色、撤回某角色菜单权限、禁用某角色/父目录或调整部门树结构导致全局 `rbac_version` 递增
- **THEN** 该在线用户下一次请求自动检测到缓存 `rbac_version` 过期，立即回源重算最新 `permissions`（仅含启用角色且祖先链全部启用的菜单权限码）与 5 档 `data_scope` 并集并回写缓存；被撤回权限的接口立即返回 HTTP 403，无需重新登录或踢人下线

#### Scenario: 同账号多端登录互不踢出
- **WHEN** 同一管理员账号先后在设备 A 与设备 B 完成登录并获得两个不同令牌
- **THEN** 设备 A 与设备 B 的令牌均可正常访问受保护接口

#### Scenario: 无效令牌、版本不匹配、账号禁用或会话存储不可用拒绝访问
- **WHEN** 客户端未携带令牌、令牌已吊销/过期、令牌记录的 `session_version` 低于账号当前版本或账号已被禁用/删除
- **THEN** 系统拒绝访问并返回 HTTP 401 统一错误信封及响应头 `X-Request-Id`
- **AND** 若会话存储服务不可用，系统 fail-closed 拒绝放行并返回 HTTP 503 统一错误信封

#### Scenario: 权限回源、登录和会话载荷不能混合不同版本
- **WHEN** 在角色读取、权限读取、范围读取或导航构建期间提交 RBAC 变更或用户状态/session_version/dept_id 变化
- **THEN** 前后版本和用户授权字段复核不一致时丢弃结果，最多三次重试；持续变化返回 503，失效会话返回 401；只缓存和返回完整稳定结果，登录失败撤销刚签发令牌且不派发成功事件

### Requirement: 当前会话查询与单端退出登录
系统 MUST 提供仅需登录即可访问的 `GET /api/v1/auth/me` 与 `POST /api/v1/auth/logout` 接口，分别返回与登录接口一致的脱敏当前用户信息、归属部门名称、真实解析的权限集合与 5 档 `data_scope` 及当前可见导航菜单树（自顶向下遇禁用或隐藏父目录即截断整棵子树，过滤按钮并自底向上裁剪空壳目录，按 `sort ASC, id ASC` 排序），以及精准吊销当前设备令牌而不影响同账号其他在线设备。

#### Scenario: 已登录用户查询当前会话信息
- **WHEN** 已认证客户端携带有效 Bearer Token 请求 `GET /api/v1/auth/me`
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data }` 与响应头 `X-Request-Id`，其中 `data` 包含 `id`、`username`、`nickname`、`email`、`phone`、`dept_id`、`dept_name`、`status`、布尔型 `is_super_admin`、真实 `permissions` 数组、`data_scope` 对象（`{ all, self_only, dept_ids }`）、完整节点结构的树形 `menus` 数组与 ISO 8601 `last_login_at`，不含 `password_hash`

#### Scenario: 父目录禁用或隐藏时截断整棵子树并自动裁剪空壳目录
- **WHEN** `sys_menu` 中存在禁用目录（`status = 0`）、隐藏目录/菜单（`visible = 0`）、按钮节点（`type = 3`）或目录下已无任何当前用户有权且可见的页面菜单时，用户请求 `GET /api/v1/auth/me`
- **THEN** 禁用或隐藏的父目录连同其下全部启用可见子目录/子菜单一起被截断不予提升暴露；返回的 `menus` 树仅包含启用可见目录与当前用户有权的页面菜单（不含按钮与空壳目录，全部无可见菜单时返回空数组 `[]`）

#### Scenario: 退出登录仅失效当前设备会话
- **WHEN** 同一账号拥有设备 A 与设备 B 两个有效令牌，且设备 A 调用 `POST /api/v1/auth/logout`
- **THEN** 系统返回 HTTP 200 并移除设备 A 令牌及其索引成员，设备 A 后续请求返回 HTTP 401，设备 B 仍保持有效

#### Scenario: 未认证访问会话接口返回 HTTP 401
- **WHEN** 未携带有效令牌的客户端请求 `GET /api/v1/auth/me` 或 `POST /api/v1/auth/logout`
- **THEN** 系统返回 HTTP 401 统一错误信封及响应头 `X-Request-Id`

### Requirement: 修改当前账号密码并强一致全量吊销会话
系统 MUST 提供仅需登录即可访问的 `PUT /api/v1/auth/password` 接口，校验 `current_password`（必填）、`new_password`（必填、8 至 64 位且不得与旧密码相同）与 `new_password_confirmation`（与 `new_password` 一致）；事务内更新密码哈希并原子递增 `session_version`，事务提交后在响应前同步吊销该账号全部活跃令牌与权限缓存。

#### Scenario: 修改个人密码成功并立即清空全部在线会话
- **WHEN** 已登录用户提交正确的 `current_password` 及合法的 `new_password` 与 `new_password_confirmation`
- **THEN** 系统更新密码哈希与 `session_version`、同步清理该账号全部活跃会话与权限缓存并返回 HTTP 200 与响应头 `X-Request-Id`
- **AND** 该账号所有设备旧令牌立即失效返回 HTTP 401

#### Scenario: 密码更新已提交但同步会话清理遇存储故障返回 HTTP 503
- **WHEN** 数据库密码哈希与 `session_version` 已提交成功，但随后的同步 Redis 会话清理因存储不可用失败
- **THEN** 系统记录含 `X-Request-Id` 的错误日志并返回 HTTP 503 明确错误（不静默返回 HTTP 200），且存储恢复后因 `session_version` 已递增，旧令牌在缓存失效或重调补偿吊销后永不复活

#### Scenario: 旧密码错误或新密码不符合规则返回 HTTP 422
- **WHEN** 用户提交错误的 `current_password`，或 `new_password` 长度不足 8 位、与确认密码不一致或与旧密码相同
- **THEN** 系统返回 HTTP 422 及对应字段级 `errors` 明细，不修改密码且不吊销当前会话

### Requirement: 认证事件契约与非阻断异常隔离语义
`system` 模块 MUST 在登录成功、登录失败与退出登录时派发结构化认证领域事件供后续运维审计模块按单向依赖订阅，登录成功事件仅在数据库提交后派发，且任何事件监听器抛出异常 MUST 被隔离并记录含 `X-Request-Id` 的错误日志，绝不改变认证接口的预期 HTTP 状态码与业务结果。

#### Scenario: 登录成功、登录失败与退出登录派发脱敏认证事件
- **WHEN** 管理员发生登录成功、登录失败（含密码错误、账号禁用或触发 429 限流）或主动退出登录
- **THEN** 系统分别派发携带时间、用户名/用户 ID、客户端 IP、User-Agent、`X-Request-Id` 与失败原因（如有）的显式事件，且绝不包含明文密码与明文令牌

#### Scenario: 认证事件监听器抛出异常不改变接口响应结果
- **WHEN** 已注册监听登录成功、登录失败或退出登录事件的监听器在派发期间抛出未捕获异常
- **THEN** 系统捕获该异常并记录含 `X-Request-Id` 的结构化错误日志，登录成功与登出仍返回 HTTP 200，登录失败仍返回原预期 HTTP 401 或 HTTP 429
