# backend/sse-push Specification

## Purpose

定义后端共享基座的 Server-Sent Events（SSE）实时消息推送契约，覆盖仅需登录的流式连接端点、部署级隔离的跨进程实时路由投递、长连接会话有效性复核与慢连接 FD 强制回收、统一通知与版本边界会话控制帧协议、事务提交后非阻断推送语义以及本地开发联调 CLI 命令行为，为异步队列长任务、系统预警警报与业务订阅推送提供统一通道。

## ADDED Requirements

### Requirement: 认证受保护的 SSE 通知流端点与标准响应头
后端基座 MUST 显式注册仅需登录即可访问的 `GET /api/v1/sse/notifications` 流式端点（拒绝未认证请求，无需额外菜单权限码）。建连认证通过后 MUST 返回 `Content-Type: text/event-stream`、`Cache-Control: no-cache, no-transform`、`Connection: keep-alive`、`X-Accel-Buffering: no` 与 `X-Request-Id` 响应头，将连接与当前认证用户、令牌哈希及签发会话版本绑定，并在连接保持期间按配置周期发送心跳注释帧维持长连接活性。

#### Scenario: 已认证管理员建立 SSE 长连接并收到初始连接确认
- **WHEN** 客户端携带有效 `Authorization: Bearer <token>` 请求 `GET /api/v1/sse/notifications`
- **THEN** 系统返回 HTTP 200 及上述标准 SSE 响应头与 `X-Request-Id`，将连接绑定到当前认证用户、会话令牌哈希与会话版本
- **AND** 立即下发一条连接就绪事件帧（`event: connected`），并在后续按固定间隔周期发送心跳保活帧

#### Scenario: 建连时原子消费当前令牌的一次性待发通知（刷新或重连不重复）
- **WHEN** 业务流程（如管理员登录成功）为新签发令牌的 `token_hash` 登记了一条短 TTL 一次性待发通知，随后客户端首次建立 `GET /api/v1/sse/notifications` 长连接
- **THEN** 服务端在发送 `event: connected` 后立即原子消费并下发该条 `event: notification` 帧
- **AND** 该客户端后续刷新页面或断线重连时不再重复收到同一条待发通知；若读取待发队列遇 Redis 异常，记录日志且不阻断 SSE 建连

#### Scenario: 未携带令牌或令牌已失效请求 SSE 端点返回 HTTP 401
- **WHEN** 匿名客户端、携带过期/已吊销/版本不匹配 Bearer Token 或已禁用账号请求 `GET /api/v1/sse/notifications`
- **THEN** 系统拒绝建立长连接，返回 HTTP 401 统一 JSON 错误信封 `{ code, msg, data }` 及响应头 `X-Request-Id`

### Requirement: 连接资源保护、发送缓冲上限与 FD 强制回收
后端基座 MUST 为每条 SSE 连接配置发送缓冲上限与单用户每工作进程并发连接上限，且不得仅依赖等待发送缓冲排空的延迟关闭导致慢客户端或半开连接长期占用底层 Socket FD：
- 超过单用户并发连接上限淘汰最旧连接时 MUST 立即强制销毁底层连接释放 FD；
- 单连接发送缓冲达到上限（慢客户端阻塞）时 MUST 立即从索引移除并强制销毁连接释放 FD；
- 下发终止帧（如 `session_revoked`）执行优雅关闭时 MUST 设置有限等待上限，若超时仍未完成关闭则强制销毁底层连接立即释放 FD。

#### Scenario: 慢客户端反复重连超出单用户上限时立即销毁最旧连接释放真实 FD
- **WHEN** 同一管理员账号在单个工作进程内建立超过上限的 SSE 连接，且最早的连接处于发送缓冲未排空状态
- **THEN** 系统立即将最旧连接从活跃索引移除并强制销毁其底层连接（不等待其发送缓冲排空），保持进程内该用户的真实 Socket 连接数严格不超过上限

#### Scenario: 单连接发送缓冲满时立即移除并强制断开
- **WHEN** 某条活跃 SSE 连接因客户端长期不读取导致发送缓冲达到上限
- **THEN** 系统立即从连接索引中移除该连接并强制销毁底层 Socket 释放内存与 FD，不影响其他正常连接

#### Scenario: 优雅关闭超时后强制销毁连接释放 FD
- **WHEN** 服务端向某连接下发 `session_revoked` 后启动优雅关闭，但客户端未在关闭宽限超时内完成 TCP 断开或缓冲排空
- **THEN** 超时触发后系统强制销毁该底层连接释放 FD；若在超时前连接已正常关闭，则自动取消兜底超时定时器

### Requirement: 部署级隔离的跨进程实时定向推送与全员广播契约
系统 MUST 支持任意后端工作进程、定时任务或独立异步队列进程向在线管理员实时推送消息，覆盖单用户定向推送、多用户批量定向推送与全员广播三种路由维度；消息通过跨进程发布/订阅总线分发至持有目标连接的 HTTP 工作进程，仅投递给目标在线连接，不影响其他用户连接。订阅通道 MUST 采用部署级唯一频道命名（不得在未配置时硬编码跨环境共享频道名），避免共享同一 Redis 实例的不同环境或不同 `REDIS_DATABASE` 之间互收通知或误踢用户；订阅通道断连恢复时 MUST 自动恢复订阅并触发存量连接会话复核。

#### Scenario: 从另一进程向指定单个或多个在线用户推送通知
- **WHEN** 业务服务、异步队列消费者或 CLI 进程向目标用户 ID 或用户 ID 列表发布一条通知消息，且对应用户在一个或多个 HTTP 工作进程上持有活跃 SSE 连接
- **THEN** 持有目标用户连接的工作进程立即通过 SSE 流向这些连接下发 `event: notification` 数据帧
- **AND** 不在目标列表内的其他在线用户不会收到该条消息

#### Scenario: 全员广播通知实时触达全部在线连接
- **WHEN** 服务端发布一条全员广播通知
- **THEN** 所有持有活跃 SSE 连接的工作进程均向当前进程内全部在线连接下发该通知帧

#### Scenario: 共用同一 Redis 实例的不同环境或数据库编号之间互不串流
- **WHEN** 环境 A（例如 `APP_ENV=local`、`REDIS_DATABASE=0`）与环境 B（例如 `APP_ENV=testing`、`REDIS_DATABASE=15` 或配置独立频道名）共用同一台 Redis 实例，且两端均存在相同 `user_id` 的活跃 SSE 连接
- **THEN** 两套部署自动解析出互不相同的 Pub/Sub 频道名
- **AND** 环境 B 发布的业务通知与 `session_revoked` 控制消息绝不会投递至环境 A，也不会断开环境 A 同 ID 用户的 SSE 连接

#### Scenario: 目标用户当前离线时静默忽略且不阻塞调用方
- **WHEN** 服务端向当前无活跃 SSE 连接的用户发布实时通知
- **THEN** 发布调用正常返回且不抛出异常、不持久化站内信记录，也不影响其他在线用户的推送通道

### Requirement: 长连接会话有效性周期复核、订阅恢复复核与存储故障关闭策略
后端基座 MUST 对保持打开的 SSE 长连接执行持续的会话有效性兜底复核（只读校验令牌仍存在、账号启用且 `session_version` 未变化，且复核不得刷新令牌滑动过期时间），以覆盖令牌自然过期与 Pub/Sub 短暂断连窗口内漏收吊销控制消息的场景：
- 按配置周期对当前工作进程内所有活跃连接执行去重会话复核；
- 当跨进程订阅通道经历中断并探测恢复后，MUST 立即对当前存量活跃连接执行一次全量会话复核；
- 若复核确认会话已过期、被吊销、账号禁用或版本失效，MUST 下发 `event: session_revoked` 并关闭连接；
- 若复核期间底层会话存储（Redis 或数据库）发生故障不可用，系统 MUST 遵循 fail-closed 原则主动关闭对应 SSE 连接（不下发误导性的 `session_revoked`，交由客户端退避重连并在恢复后经认证中间件重新核验），防止失效会话在存储异常期间持续接收推送。

#### Scenario: 令牌自然过期或漏收吊销消息时在周期复核中被及时踢出
- **WHEN** 某条活跃 SSE 连接对应的令牌已自然过期，或在 Pub/Sub 断连期间已被吊销/禁用/改密
- **THEN** 在下一次周期会话复核执行时，系统识别该会话已失效，立即向该连接下发 `event: session_revoked` 并关闭连接
- **AND** 周期复核校验仍有效的会话时，绝不延长该令牌的剩余 TTL

#### Scenario: Pub/Sub 订阅通道恢复后立即复核全部存量活跃连接
- **WHEN** 工作进程的 Redis Pub/Sub 订阅通道短暂中断后重新恢复，且中断期间某活跃连接对应的会话已被吊销
- **THEN** 通道恢复探测触发后系统立即对全部存量活跃连接执行复核，迅速向已失效连接下发 `event: session_revoked` 并关闭，正常有效连接保持不受影响

#### Scenario: 会话复核遇底层存储不可用时 fail-closed 关闭连接且不误报登出
- **WHEN** 执行周期或恢复后会话复核时，Redis 或数据库会话存储抛出不可用异常
- **THEN** 系统记录结构化错误日志并立即关闭对应 SSE 底层连接以阻断潜在失效会话继续收推
- **AND** 关闭前不发送 `event: session_revoked` 帧，避免正常在线用户因瞬时存储抖动被误判强制退出，客户端随后经退避重连重新走标准认证流程

### Requirement: 统一 5 级通知载荷与带版本边界的会话控制帧协议
SSE `event: notification` 帧的 JSON 载荷 MUST 遵循统一契约，包含必填字段 `id`、`level`（限定为 `info`、`success`、`progress`、`warning`、`alert` 五种枚举值）、`title`、`content` 与 ISO 8601 格式 `created_at`（带 `Asia/Shanghai` 时区），并支持可选扩展字段 `category`、`topic`、`duration_ms`、`progress`（`0` 至 `100` 数值或 `null` 表示不确定进度）与站内安全动作 `action`（`{ label, to }`）。发布入口 MUST 校验非法级别、非法进度范围与不安全跳转路径。会话吊销控制消息 MUST 支持按精确令牌哈希集合匹配，或在全量用户吊销时携带有效版本边界（`min_valid_session_version`）或此次实际吊销令牌哈希集合，防止迟到控制消息误伤吊销后重新登录的新会话。

#### Scenario: 发布自动消失、预警、警报与长任务进度通知载荷
- **WHEN** 调用方分别发布 `info`、`success`、`progress`、`warning` 或 `alert` 级别通知（可携带 `category`、`topic`、`duration_ms`、`progress` 与以单斜杠开头的站内 `action.to`）
- **THEN** 服务端序列化并推送结构合法的 JSON 载荷；当未显式传入 `id` 或 `created_at` 时由服务端自动补齐全局唯一 `id` 与当前 `Asia/Shanghai` ISO 8601 时间
- **AND** `warning` 与 `alert` 级别忽略自动消失时间语义（客户端不会自动关闭）

#### Scenario: 拒绝非法消息级别、越界进度或不安全跳转路径
- **WHEN** 调用方传入未定义的 `level`、超出 `0..100` 范围的 `progress` 或包含外部协议/双斜杠（如 `https://`、`//`、`javascript:`）的 `action.to`
- **THEN** 发布入口立即抛出参数校验异常并拒绝发布，避免污染在线客户端状态

#### Scenario: 按令牌哈希或版本边界发送会话失效控制帧且不误伤新会话
- **WHEN** 服务端向指定会话令牌哈希列表下发 `session_revoked`，或在全量吊销递增 `session_version`（例如由 `1` 增至 `2`）后下发携带 `min_valid_session_version = 2` 的用户级 `session_revoked`
- **THEN** 工作进程仅对令牌哈希命中集合或 `session_version < 2` 的旧连接写入 `event: session_revoked`（含 `reason` 与 ISO 8601 时间）并启动受控关闭
- **AND** 若该用户在旧会话清理后已重新登录并持有 `session_version >= 2` 的新令牌连接，即使旧吊销控制消息延迟到达，新连接仍保持活跃不受影响

### Requirement: 事务提交后推送与外部副作用失败隔离
推送基座 MUST 提供与统一事务管理器联动的提交后推送入口：在数据库事务内部登记的推送消息 MUST 延迟至对应连接最外层事务真实提交后才执行发布；若事务回滚则 MUST 丢弃未发送推送；当底层消息总线临时不可用时，推送异常 MUST 被隔离记录含 `X-Request-Id` 的结构化日志而不破坏已完成提交的业务状态。

#### Scenario: 事务提交后发布通知，事务回滚不发送通知
- **WHEN** 业务代码在数据库事务内调用提交后推送入口，随后该事务正常提交或发生异常回滚
- **THEN** 仅在最外层事务成功提交后向跨进程通道发布该通知
- **AND** 若事务回滚（或内层嵌套事务局部回滚），对应已登记推送被丢弃且在线客户端不会收到误报消息

#### Scenario: 消息总线不可用时隔离失败并记录结构化日志
- **WHEN** 提交后推送或非阻断控制推送执行时 Redis 发布连接异常不可用
- **THEN** 系统记录包含 `X-Request-Id` 与脱敏上下文的错误日志，绝不伪造数据库回滚或覆盖调用方已成功的业务结果

### Requirement: 本地开发联调 CLI 推送命令
系统 MUST 提供仅在命令行执行的 `sse:test-push` 调试命令，支持按目标用户或全员广播推送 5 种级别通知、自定义可选字段以及一键演示长任务进度推进与多卡片折叠场景，且不得暴露任何公开或调试用途的 HTTP 推送接口。

#### Scenario: 使用 CLI 命令定向或广播推送指定级别通知
- **WHEN** 开发者在后端目录执行 `sse:test-push` 并指定 `--user` 或 `--broadcast` 以及 `--level`、`--title`、`--content` 等参数
- **THEN** 命令校验参数合法性后通过同一推送基座向对应在线客户端实时推送通知并输出发送摘要
- **AND** 若缺少目标参数或传入非法 `level` / `progress` / `action-to`，命令返回非零退出码并输出清晰错误说明

#### Scenario: 使用 CLI 命令演示长任务进度演进与全类型堆栈效果
- **WHEN** 开发者执行 `sse:test-push` 的长任务演示模式（`--demo=task`）或全级别演示模式（`--demo=all`）
- **THEN** 长任务演示以同一稳定 `id` 依次推送 `progress` 百分比更新并最终切换为 `success`（附带可选站内跳转）；全级别演示依次推送 `info`、`success`、`progress`、`warning` 与 `alert` 便于验证前端折叠与常驻保护
