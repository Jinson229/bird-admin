# system/auth-session Specification Delta

## ADDED Requirements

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
`system` 模块在 `AuthService::login()` 完成认证与令牌签发后，MUST 非阻断地通过共享 SSE 基座为本次签发令牌登记一条短 TTL 一次性 `success` 级别登录欢迎通知（如「登录成功 / 欢迎回来」），由客户端进入后台建立 SSE 长连接时立即送达并消费即焚；若登记过程遇 Redis 异常，MUST 隔离记录含 `X-Request-Id` 的错误日志而不阻断登录接口返回 HTTP 200。

#### Scenario: 登录成功后首次建立 SSE 连接收到后端推送的登录欢迎通知
- **WHEN** 管理员通过 `POST /api/v1/auth/login` 登录成功，随后前端进入后台并携带该新令牌建立 `GET /api/v1/sse/notifications` 连接
- **THEN** 后端在登录阶段已为该令牌哈希登记一次性 `success` 欢迎通知，SSE 建连后立即向该会话下发登录成功通知帧
- **AND** 若登录登记待发通知时 Redis 临时不可用，登录接口仍按既有契约返回 HTTP 200 与有效令牌，不中断登录主流程
