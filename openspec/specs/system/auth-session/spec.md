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

### Requirement: 当前登录管理员个人资料查询与自助更新
系统 MUST 提供仅需登录即可访问的 `GET /api/v1/auth/profile` 与 `PUT /api/v1/auth/profile` 接口，支持当前管理员查看完整脱敏个人资料与归属概览，并仅限自助修改 `nickname`、`email`、`phone` 与 `remark`（自我简介）；更新 MUST 仅写白名单字段、保留显式 `null` 语义且不递增 `session_version`。

#### Scenario: 查询当前登录管理员完整个人资料
- **WHEN** 已认证客户端携带有效 Bearer Token 请求 `GET /api/v1/auth/profile`
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data }` 及响应头 `X-Request-Id`
- **AND** `data` 包含 `id`、`username`、`nickname`、`email`、`phone`、`remark`、`dept_id`、`dept_name`、`status`、布尔型 `is_super_admin`、启用态 `roles` 摘要数组、`data_scope` 对象、ISO 8601 `last_login_at`、`last_login_ip`、`created_at` 与 `updated_at`，绝不含 `password_hash` 或 `session_version`

#### Scenario: 自助更新个人基础资料成功且不中断在线会话
- **WHEN** 已认证客户端向 `PUT /api/v1/auth/profile` 提交合法的 `nickname`（1 至 64 字符）、可空 `email`、可空 `phone` 与可空 `remark`（最长 255 字符）
- **THEN** 系统在事务内校验当前账号仍处于启用态后仅更新白名单字段与 `updated_at`，返回 HTTP 200、最新个人资料与响应头 `X-Request-Id`
- **AND** `session_version` 保持不变，当前与同账号其他在线会话均保持有效，且操作记录写入审计日志

#### Scenario: 提交非法字段、空串清空或越权特权字段时按安全契约处理
- **WHEN** 客户端向 `PUT /api/v1/auth/profile` 提交空 `nickname`、格式错误的 `email`/`phone`、用空字符串 `""` 替代 `null` 的 `email`/`phone` 或超长 `remark`
- **THEN** 系统返回 HTTP 422 与字段级 `errors` 明细及响应头 `X-Request-Id`，不写入任何变更
- **AND** 若请求体额外夹带 `username`、`status`、`dept_id`、`role_ids`、`is_super_admin` 或 `session_version`，系统 MUST 忽略且绝不修改这些受控字段

#### Scenario: 未认证或账号已禁用访问个人资料接口返回 HTTP 401
- **WHEN** 匿名客户端、已失效令牌或已禁用账号请求 `GET /api/v1/auth/profile` 或 `PUT /api/v1/auth/profile`
- **THEN** 系统返回 HTTP 401 统一错误信封及响应头 `X-Request-Id`

### Requirement: 当前账号多端在线会话查询与自主下线
系统 MUST 提供仅需登录即可访问的 `GET /api/v1/auth/sessions`、`DELETE /api/v1/auth/sessions/{sessionId}` 与 `POST /api/v1/auth/sessions/revoke-others` 接口，用于查看当前账号的活跃多端会话并下线其他单个或全部在线设备；响应 MUST 返回服务端派生的不可逆 `session_id` 而绝不暴露原始令牌哈希。

#### Scenario: 查询当前账号全部活跃在线会话并标记当前设备
- **WHEN** 同一管理员账号在设备 A 与设备 B 均处于有效登录状态，设备 A 请求 `GET /api/v1/auth/sessions`
- **THEN** 系统过滤已过期及 `session_version` 不匹配的失效会话并同步清理悬空索引成员，返回 HTTP 200、`{ code: 0, msg, data: { items } }` 及响应头 `X-Request-Id`
- **AND** 每条会话仅包含派生 `session_id`、布尔型 `is_current`、`ip`、`user_agent`、ISO 8601 `issued_at` 与 `expires_at`（不含明文令牌与原始 `token_hash`），并按 `is_current DESC, issued_at DESC, session_id ASC` 稳定排序

#### Scenario: 精准下线当前账号的其他单个在线设备
- **WHEN** 设备 A 调用 `DELETE /api/v1/auth/sessions/{sessionId}` 指定设备 B 的 `session_id`
- **THEN** 系统仅在当前用户会话索引内匹配并吊销设备 B 对应令牌，返回 HTTP 200 及响应头 `X-Request-Id` 并写入审计日志
- **AND** 设备 B 后续请求立即返回 HTTP 401，设备 A 当前会话继续保持有效

#### Scenario: 尝试下线当前设备或不存在/他人的会话被拒绝
- **WHEN** 设备 A 调用 `DELETE /api/v1/auth/sessions/{sessionId}` 传入当前设备的 `session_id`，或传入不存在/属于其他管理员的 `session_id`
- **THEN** 指向当前设备时返回 HTTP 422 提示走退出登录流程，不存在或不属于当前管理员时返回 HTTP 404，均不影响任何既有在线会话

#### Scenario: 一键下线其他全部在线设备并保留当前会话
- **WHEN** 设备 A 调用 `POST /api/v1/auth/sessions/revoke-others`
- **THEN** 系统批量吊销当前账号除设备 A 外的全部活跃会话并返回 HTTP 200、`{ revoked_count }` 及响应头 `X-Request-Id` 并写入审计日志
- **AND** 其他设备令牌立即失效返回 HTTP 401，设备 A 当前令牌与账号 `session_version` 保持不变

#### Scenario: 未认证或会话存储不可用时拒绝访问
- **WHEN** 未认证客户端请求任一在线会话接口，或执行会话查询/下线时底层会话存储不可用
- **THEN** 未认证请求返回 HTTP 401，会话存储故障 fail-closed 返回 HTTP 503 统一错误信封及响应头 `X-Request-Id`

### Requirement: 会话吊销实时触发带版本边界的 SSE 断开信号与只读会话复核
`system` 模块在完成任意会话吊销操作（包括强制管理员下线、禁用账号、重置密码、修改密码、删除账号、单端退出登录、自助下线单个其他在线设备以及一键下线其他全部在线设备）且数据库提交与 Redis 会话清理成功后，MUST 非阻断地通过共享 SSE 推送基座下发 `session_revoked` 控制信号以触发服务端关闭受影响会话的 SSE 连接，并 MUST 避免迟到的全量吊销控制消息误伤随后重新登录的新会话；同时 `system` 模块 MUST 提供只读会话有效性复核实现供 SSE 长连接在周期复核与订阅恢复时核验存量连接（校验令牌存在、账号启用与 `session_version` 匹配，且绝不刷新令牌滑动 TTL）。任何 SSE 推送异常 MUST 被隔离并记录含 `X-Request-Id` 的结构化日志，绝不改变原认证或管理接口的 HTTP 状态码与既有吊销语义。

#### Scenario: 强制下线、禁用、改密或重置密码后实时断开旧会话且迟到信号不误伤新登录会话
- **WHEN** 管理员 A 持有 `session_version = 1` 的活跃 SSE 连接，随后发生强制下线、禁用账号、重置密码或修改个人密码（数据库 `session_version` 递增至 `2` 并清空旧令牌），且在控制消息延迟到达工作进程前，管理员 A 已重新登录并建立 `session_version = 2` 的新 SSE 连接
- **THEN** 延迟到达的 `session_revoked` 控制消息携带有效版本边界 `min_valid_session_version = 2`（及此次实际吊销的令牌哈希集合）
- **AND** 仅 `session_version < 2` 或令牌哈希命中集合的旧连接收到 `event: session_revoked` 并被关闭；`session_version = 2` 的新登录连接保持活跃不受影响

#### Scenario: 删除账号后实时断开该账号所有历史活跃 SSE 连接
- **WHEN** 管理员 A 持有活跃 SSE 连接并被执行删除账号操作且完成 Redis 全量会话吊销
- **THEN** 系统基于此次实际吊销的令牌哈希集合与账号终止标记下发 `session_revoked`，立即断开管理员 A 的全部在线 SSE 连接

#### Scenario: 单端退出登录或自助下线其他设备仅精准断开被吊销会话的 SSE 连接
- **WHEN** 管理员 A 在设备 1 与设备 2 均持有活跃 SSE 连接，随后在设备 1 执行单端退出登录、精准下线设备 2 或一键下线其他全部设备
- **THEN** 系统仅按被吊销会话对应的令牌哈希精准下发 `event: session_revoked` 并关闭对应设备的 SSE 连接
- **AND** 未被吊销的另一台设备的 SSE 连接保持活跃不受影响

#### Scenario: 长连接只读会话复核准确识别有效、过期与存储异常状态
- **WHEN** SSE 推送基座调用 `system` 提供的会话有效性复核能力检查活跃连接对应的 `user_id`、`token_hash` 与 `session_version`
- **THEN** 若令牌有效、账号启用且 `session_version` 匹配则返回有效，且不触发令牌滑动续期；若令牌已过期、已吊销、账号禁用或 `session_version` 不匹配则返回无效；若底层会话存储不可用则抛出存储异常供 SSE 基座 fail-closed 关闭连接

#### Scenario: SSE 控制信号发布失败不阻断原会话吊销接口
- **WHEN** 上述任一会话吊销操作已完成数据库与 Redis 吊销，但随后发布 SSE `session_revoked` 控制信号时遇到 Redis 发布异常
- **THEN** 系统捕获并记录含 `X-Request-Id` 的结构化错误日志，原接口仍按既有契约返回 HTTP 200 且会话令牌已处于有效吊销状态

### Requirement: 管理员登录成功后通过后端 SSE 发送一次性欢迎通知
`system` 模块在 `AuthService::login()` 完成认证与令牌签发后，MUST 非阻断地通过共享 SSE 基座为本次签发令牌登记一条短 TTL 一次性 `success` 级别登录欢迎通知（按本次登录请求协商的语言生成对应中/英文 `title`、`content` 与 `category`），由客户端进入后台建立 SSE 长连接时立即送达并消费即焚；若登记过程遇 Redis 异常，MUST 隔离记录含 `X-Request-Id` 的错误日志而不阻断登录接口返回 HTTP 200。

#### Scenario: 登录成功后首次建立 SSE 连接收到后端推送的登录欢迎通知
- **WHEN** 管理员携带 `Accept-Language: zh-CN` 或 `Accept-Language: en-US` 通过 `POST /api/v1/auth/login` 登录成功，随后前端进入后台并携带该新令牌建立 `GET /api/v1/sse/notifications` 连接
- **THEN** 后端在登录阶段按本次登录请求语言为该令牌哈希登记一次性 `success` 欢迎通知（中文如「登录成功 / 欢迎回来，…」，英文如 `Login Successful / Welcome back, ...`），SSE 建连后立即向该会话下发该通知帧
- **AND** 若登录登记待发通知时 Redis 临时不可用，登录接口仍按既有契约返回 HTTP 200 与有效令牌，不中断登录主流程

### Requirement: 认证与会话响应消息多语言化
`system` 认证与会话相关接口（登录、登出、个人资料、改密与在线会话管理）返回的错误提示、422 校验字段明细及业务冲突消息 MUST 按当前请求的 `Accept-Language` 返回对应简体中文或英文文案。

#### Scenario: 中英文请求下认证失败与校验失败返回对应语言提示
- **WHEN** 客户端分别携带 `Accept-Language: zh-CN` 与 `Accept-Language: en-US` 提交错误密码或空的 `current_password`
- **THEN** 两次请求分别返回 HTTP 401 或 HTTP 422 统一信封及 `X-Request-Id`
- **AND** `zh-CN` 请求返回简体中文 `msg`（及中文 `errors`），`en-US` 请求返回英文 `msg`（及英文 `errors`）
