# Design

## Context

`bird-admin` 是前后端分离的单仓模块化管理后台（详见 `proposal.md` - Why）：
- 后端运行于 PHP 8.5+ / Webman 2.x / Workerman v5.2 多进程常驻内存模型（`config/process.php` 默认 `count => cpu_count() * 4`），认证采用基于 Redis 会话存储与持久化 `session_version` 的有状态 Bearer Token（`RedisTokenAuthenticator` + `RedisSessionStore`），`PermissionMiddleware` 已原生支持 `auth_only => true` 路由参数，`TransactionManager` 已支持三维隔离的 `afterCommit` 外部副作用提交后回调；
- Workerman v5 原生提供 `Workerman\Protocols\Http\ServerSentEvents` 帧编码器，且 `Workerman\Protocols\Http\Response::__toString()` 仅在 `Content-Type === 'text/event-stream'` 时直出 SSE 响应头（不追加 `Content-Length`、保持 TCP 连接开放）；`Workerman\Connection\TcpConnection::close()` 在发送缓冲非空时仅置为 `STATUS_CLOSING` 等待排空，唯有 `destroy()` 立即释放底层 Socket FD；
- Redis Pub/Sub 频道在单台 Redis 实例内是全局命名空间，**不按 `REDIS_DATABASE` 编号隔离**；且 `workerman/redis` v2.1.1 客户端已内置自动重连与自动重新 `SUBSCRIBE`；
- 前端运行于 React 19 / TypeScript strict / Tailwind CSS / shadcn/ui，已在 `AppProviders.tsx` 挂载全局 Sonner `<Toaster position="top-right" />`；核查本地 `sonner` v2.0.8 源码确认其新项固定插队首、且始终按 `index + 1 <= visibleToasts` 隐藏超出条目（即使悬停展开态也不会显示被隐藏项），但原生支持动态 `offset` / `mobileOffset` 对象。

## Goals / Non-Goals

**Goals:**
- 在 `backend/app/common/sse/` 与 `frontend/src/common/sse/` 建立零业务耦合的轻量化实时 SSE 推送基座，供后续异步队列长任务、系统预警警报与 SPI 广告媒体订阅等业务场景统一复用；
- 通过薄适配器严格复用 `workerman/redis` 公开 API 与原生自动重连/重订机制，并采用部署级隔离的默认频道命名防止多环境串流；
- 建立长连接全生命周期安全闭环：周期性只读会话复核 + 订阅恢复后存量全量复核 + 存储异常 fail-closed 关闭 + 带版本边界与令牌哈希集合的精准防误伤吊销 + 缓冲满/超时强制 `destroy()` 释放真实 FD；
- 实现可控优先级排序（`alert` 恒定置顶）、参考 Ant Design 逻辑的超个数/超窗口高度自动折叠与连续 DOM 平滑展开/折叠动画、每卡展示 `HH:mm` 消息时间、倒计时进度条悬停暂停、长任务原地进度更新、与既有 Sonner `<Toaster>` 动态偏移无重叠协同，以及「同源 + 同账号 + 同 Token」精准隔离的多标签页复用与 `useSseTopic` Hook；
- 提供仅限命令行执行的 `sse:test-push` 调试命令，支持单条与一键演示联调。

**Non-Goals:**
- 不建数据库通知表（无 Phinx 迁移）、不做站内信收件箱页面或未读数角标；
- 不做服务端断线重连历史消息补发（纯在线实时投递，重要业务消息由各业务模块自行归档日志查表）；
- 不暴露任何调试或测试用途的 HTTP 推送接口；
- 不改变现有 `common -> core -> business` 单向分层规则，不引入 ORM、魔术方法代理、`readonly`、全局隐式前端事件总线或 `Proxy` 拦截。

## Decisions

### 1. 后端分层归属与显式组件边界（`backend/app/common/sse/` 与 `backend/app/common/auth/`）

- **选择**：将 SSE 基座置于 Layer 0 共享基座 `backend/app/common/sse/`，并在 `backend/app/common/auth/` 补充只读会话复核抽象（不反向依赖 `system`），严禁魔术方法代理（`__call`/`__callStatic` 等）、动态字符串派发、Repository 冗余层或 `readonly`：
  - `app\common\auth\AuthContext`：新增可选属性 `?int $sessionVersion = null` 与 `sessionVersion(): ?int`（`RedisTokenAuthenticator` 鉴权成功后传入当前令牌对应的 `session_version`）；
  - `app\common\auth\SessionRevalidatorInterface`：声明 `isSessionActive(int|string $userId, string $tokenHash, ?int $expectedSessionVersion = null): bool`，由 `system` 模块实现并在 `config/dependence.php` 绑定；只读校验令牌仍存在、账号启用且 `session_version` 未变化，**绝不调用 `refreshTokenIfNeeded()` 防止挂机心跳无限续期令牌**，底层存储故障时抛出 `ServiceUnavailableException`；
  - `SseLevel`（backed string `enum`：`INFO = 'info'`、`SUCCESS = 'success'`、`PROGRESS = 'progress'`、`WARNING = 'warning'`、`ALERT = 'alert'`）；
  - `SseConnectionInterface` 与 `WorkermanSseConnection`：显式区分 `send(string $payload)`、`close(?string $finalPayload = null)`（优雅关闭）与 `destroy()`（立即断开释放底层 FD），并暴露 `setMaxSendBufferSize(int $bytes)`、`onBufferFull(callable $callback)` 与 `onClose(callable $callback)`，使 `SseConnectionHub` 可在 Pest 单测中零 Socket 全量验证真实连接数与销毁行为；
  - `SseSubscriberInterface` 与 `WorkermanRedisSubscriber`：薄适配器隔离 `Workerman\Redis\Client` 公开接口（`subscribe` / `close`），便于单测注入并杜绝直接耦合内部连接对象；
  - `SsePayloadValidator`：无状态校验与规范化器（使用 PHPStan `@phpstan-type` array-shape）：校验 `level`、非空 `title`/`content`、`duration_ms`（`1000..60000`）、`progress`（`null` 或 `0..100`）、`action.to`（仅允许单斜杠站内路径，拒绝 `//`、`\`、协议头），自动补齐唯一 `id` 与 `Asia/Shanghai` ISO 8601 `created_at`；
  - `SseConnectionHub`（Worker 进程级长连接注册表，由 `support\Container::get(SseConnectionHub::class)` 持有当前 Worker 单例；严禁存请求级业务状态）：
    - 索引结构：`connectionsById`（保存 `connection`、`userId`、`tokenHash`、`sessionVersion`、`registeredAt`）、`userConnectionIds`、`tokenHashConnectionIds`，以及 `closingTimers`（追踪优雅关闭宽限超时定时器与关闭中连接）；
    - 提供 `register`、`unregister`、`dispatchEnvelope`、`sendHeartbeats`、`revalidateAll`、`activeCount`、`closingCount` 等显式方法；
  - `SseNotifier`（对外唯一显式具名发布门面）：
    - `pushToUser` / `pushToUsers` / `broadcast` 及对应的 `pushToUserAfterCommit` / `pushToUsersAfterCommit` / `broadcastAfterCommit`（委托 `TransactionManager::afterCommit()`）；
    - `revokeUserSessions(int|string $userId, string $reason = 'session_revoked', ?int $minValidSessionVersion = null, array $revokedTokenHashes = [], bool $accountTerminated = false): void`；
    - `revokeTokenSessions(array $tokenHashes, string $reason = 'session_revoked'): void`；
    - `publishProbe(string $workerTag, string $nonce): void`（供订阅恢复探测使用）；
    - 发布侧经同步 `support\Redis::publish($channel, $json)` 投递；提交后推送、`revoke*` 与探活发布异常均内部捕获隔离并写入含 `X-Request-Id` 的结构化日志。
  - `SseWorkerBootstrap`（接入 `config/bootstrap.php`）与 `SseController`（显式路由 `GET /api/v1/sse/notifications`，在 `config/route.php` 注册并配置 `->setParams(['auth_only' => true])`）。

### 2. 部署级唯一 Redis 频道命名与 `workerman/redis` 原生重连对齐

- **环境隔离频道命名（解决 Redis Pub/Sub 不按 DB 编号隔离的问题）**：
  - `backend/config/sse.php` 优先读取非空 `SSE_REDIS_CHANNEL`；
  - 当 `SSE_REDIS_CHANNEL` 未显式设置时，按当前部署环境变量确定性派生唯一频道名：
    `bird:{APP_ENV}:db{REDIS_DATABASE}:{substr(hash('sha256', DB_DATABASE . '|' . APP_KEY), 0, 8)}:sse:dispatch`；
  - 同一套部署的 HTTP Worker、未来异步队列 Worker 与 `sse:test-push` CLI 命令共享同一 `.env`，自动解析到相同频道；共用同一 Redis 实例的不同环境（如 `local/db0` 与 `testing/db15`）或不同 `DB_DATABASE` 自动落入不同频道，杜绝跨环境串流与误踢。
- **严格复用 `workerman/redis` v2.1.1 公开 API 与原生自动重连**：
  - `WorkermanRedisSubscriber` 仅调用 `Workerman\Redis\Client` 官方公开接口：`new Client("redis://{$host}:{$port}")`、按 `config/redis.php` 配置非空密码时调用公开 `$client->auth($password)`，以及 `$client->subscribe($channel, $handler)` 与 `$client->close()`；
  - **严禁**在内部连接属性上外挂自定义 `close`/`error` 重连循环，完全复用 `workerman/redis` 内置自动重连与自动重新 `SUBSCRIBE` 机制，避免重复重连与订阅连接泄漏；
  - 仅在 `SseWorkerBootstrap::start()` 进程首次启动若 Redis 尚未就绪导致初次构造/订阅抛异常时，用单次 `Workerman\Timer` 做有限次延迟引导重试，成功后交由原生客户端托管。
- **频道消息信封**：
  - 通知消息：`{ "kind": "notification", "target": "user"|"users"|"broadcast", "user_ids": [...], "payload": { ... } }`
  - 会话吊销控制消息：`{ "kind": "session_revoked", "target": "user"|"tokens", "user_id": ..., "min_valid_session_version": int|null, "revoked_token_hashes": [...], "account_terminated": bool, "token_hashes": [...], "payload": { "reason": "...", "revoked_at": "..." } }`
  - 通道探活帧：`{ "kind": "probe", "worker_tag": "...", "nonce": "..." }`（仅用于检测订阅通道中断与恢复，不向客户端下发任何 SSE 帧）。

### 3. 长连接会话有效性复核（周期 + 订阅恢复 + Fail-Closed）

- **周期性只读复核**：
  - `SseWorkerBootstrap` 注册独立周期 `Timer`（`SSE_SESSION_REVALIDATE_INTERVAL`，默认 `60` 秒），调用 `SseConnectionHub::revalidateAll($revalidator)`；
  - 对同一 `(userId, tokenHash)` 的多条连接先去重再单次调用 `SessionRevalidatorInterface::isSessionActive(...)`，避免放大 Redis/DB 压力；
  - 若返回 `false`（令牌自然过期、已被吊销、账号禁用或 `session_version` 变化）：对该连接下发 `event: session_revoked`（`reason: 'session_expired_or_revoked'`）并启动受控关闭；
  - 若抛出异常（Redis 或数据库存储不可用）：记录含上下文的结构化错误日志，按 **fail-closed** 原则直接调用 `destroy()` 立即关闭受影响连接（**不下发 `session_revoked` 帧**），既立即阻断潜在失效会话继续收推，又避免瞬时存储抖动导致正常用户被误判强退（前端将进入指数退避重连并在恢复后经 `AuthMiddleware` 重新鉴权：失效返 401 退出、有效返 200 恢复）。
- **Pub/Sub 订阅恢复后的存量连接复核**：
  - 仅使用公开接口实现轻量化通道探活：当 `SseConnectionHub` 存在活跃连接时，按 `SSE_PUBSUB_PROBE_INTERVAL`（默认 `30` 秒）记录上次探活状态并发布一条轻量 `kind: 'probe'` 帧；若上一轮探活未在宽限期内收到回环（标记 `subscriptionDegraded = true`），则一旦后续重新收到任意频道帧（表明 `workerman/redis` 原生重连与重订已完成恢复），立即清除降级标记并触发 `SseConnectionHub::revalidateAll()`，第一时间清退断连窗口内漏收吊销消息的失效连接。

### 4. 连接资源边界、缓冲满处理与 FD 强制释放

- **单连接发送缓冲保护**：
  - 每条注册到 `SseConnectionHub` 的连接在注册时即调用 `setMaxSendBufferSize(config('sse.max_send_buffer_size', 65536))` 并绑定 `onBufferFull` 回调；
  - 一旦触发 `onBufferFull`（慢客户端长期不读取导致缓冲积压）或 `send()` 抛错，立即从 `SseConnectionHub` 注销并调用 `destroy()` 强制关闭底层 Socket 释放 FD 与内存。
- **单用户并发上限与双阶段关闭兜底**：
  - 超出 `SSE_MAX_CONNECTIONS_PER_USER`（默认 `10`）淘汰最旧连接时，直接调用 `destroy()` 立即释放底层 FD，绝不等待慢客户端排空旧缓冲；
  - 下发 `session_revoked` 终止帧时执行双阶段关闭：先将连接移出活跃索引、调用 `close($revokedFrame)` 尝试刷出最后一帧，同时登记单次兜底超时定时器（`SSE_CLOSE_GRACE_TIMEOUT_MS`，默认 `1000` 毫秒）；若宽限期内未触发 `onClose`，超时回调立即调用 `destroy()` 强制释放 FD；若提前正常关闭则取消定时器并清理 `closingTimers`。
- **Webman SSE 响应头与首帧时序**：
  - `SseController::notifications(Request $request)` 返回 `new Response(200, ['Content-Type' => 'text/event-stream', 'Cache-Control' => 'no-cache, no-transform', 'Connection' => 'keep-alive', 'X-Accel-Buffering' => 'no'])`，保证经 `RequestIdMiddleware` 与 `CorsMiddleware` 附加 `X-Request-Id` 与 CORS 头，且命中 Workerman 原生 SSE 头直出分支；首帧 `event: connected` 通过可注入的下一 tick 调度器在响应头刷出后立即写入；若当前 `tokenHash` 存在尚未消费的一次性待发通知（例如登录成功欢迎通知），则在 `connected` 帧之后原子消费（`GETDEL`）并立即下发 `event: notification` 帧，消费即焚，刷新页面或断线重连不会重复弹出，Redis 读取异常时静默记录含 `X-Request-Id` 日志而不阻断建连。

### 5. `system` 模块精准吊销与版本边界防误伤（单向 `core -> common`）

- **解决迟到全量吊销误伤新会话**：
  - `RedisSessionStore::revokeAllForUser(int $userId): array` 返回本次实际清理的旧令牌哈希列表 `$revokedTokenHashes`；
  - `UserService::kick`、`UserService::update`（禁用）、`UserService::resetPassword`、`AuthService::changePassword` 在数据库事务递增 `session_version` 至 `$newSessionVersion` 并提交、完成 `revokeAllForUser` 后，调用 `SseNotifier::revokeUserSessions($userId, $reason, minValidSessionVersion: $newSessionVersion, revokedTokenHashes: $revokedTokenHashes)`；
  - `UserService::delete` 完成吊销后传入 `accountTerminated: true` 与 `$revokedTokenHashes`；
  - `AuthService::logout`、`AuthService::revokeSession` 与 `AuthService::revokeOtherSessions` 仅传入实际被吊销的精确 `$tokenHashes` 调用 `SseNotifier::revokeTokenSessions($tokenHashes, $reason)`；
  - `SseConnectionHub` 消费用户级 `session_revoked` 时严格执行版本边界过滤：
    - 若 `account_terminated === true`：关闭该 `userId` 下全部连接；
    - 否则仅关闭满足 `($minValidSessionVersion !== null && $conn->sessionVersion !== null && $conn->sessionVersion < $minValidSessionVersion)` **或** `in_array($conn->tokenHash, $revokedTokenHashes, true)` 的连接；
    - **登录成功一次性待发 SSE 通知**：`SseNotifier`（或 `SsePendingNotificationStore`）提供 `queuePendingForToken(string $tokenHash, array $notification, int $ttlSeconds = 30): void` 与 `consumePendingForToken(string $tokenHash): list<SseNotificationPayload>`（Redis Key 按部署隔离频道前缀 + `tokenHash` 命名，原子消费即焚且异常完全隔离）；`AuthService::login()` 签发令牌后非阻断登记一条 `success` 级别欢迎通知（`title: '登录成功'`、`content: '欢迎回来，{nickname}'`、`duration_ms: 4000`、`category: '登录提醒'`），前端 `LoginPage.tsx` 不再硬编码 `notify.success('登录成功！欢迎回来')`。

### 6. 前端 SSE 客户端、同 Token 多标签页协调与可控排序右上角堆栈（`frontend/src/common/sse/`）

- **目录与显式导出边界**（位于 `frontend/src/common/sse/`，严禁反向引用 `src/modules/*`，`src/components/ui/` 保持纯粹原语不耦合 SSE）：
  - `types.ts`：TS 严格类型与 Zod Schema（禁用 `any`）；
  - `parser.ts`：纯函数增量 SSE 帧解析器（兼容 `\n`/`\r\n`、跨 chunk 拆包、多行 `data:`、`event:`/`id:` 与 `: ping` 注释忽略）；
  - `client.ts`：基于 `fetch` + `ReadableStream` + `AbortController` 的流式客户端，复用 `resolveDefaultApiBaseUrl()`、`getBoundAuthToken()` 与 `X-Request-Id`；HTTP 401 立即停止重连并上报认证失效，非 401 断流（含服务端存储故障 fail-closed 关闭）执行带抖动指数退避重连（`1s -> 2s -> ... -> 30s`），最终含抖动延迟也不得超过 `30s`；有效 SSE 连接持续稳定至少 `30s` 后才重置退避次数，反复短暂的 HTTP 200 断流继续递增退避；每次重试前取消当前请求及未读取的错误响应体，停止后迟到的响应同样释放；畸形通知默认记录不含原始载荷的调试告警后丢弃，仍继续处理后续合法帧；
  - `tabCoordinator.ts`（**统一契约：同源 + 同账号 + 同 Token 复用，不同 Token 彻底隔离**）：
    - 使用纯 TypeScript 同步 SHA-256（不依赖 HTTPS-only `crypto.subtle`，兼容所有本地 HTTP 与 jsdom 环境）计算不可逆频道名 `bird:sse:tab:${sha256(userId + ':' + token).slice(0, 24)}`（绝不暴露明文 Token）；
    - 同一频道内通过主从租约心跳 + `beforeunload` 主动让权实现单连接复用与故障接管；
    - 同账号持有不同 Token 时落入不同频道各自独立建连，精准吊销 Token A 时绝不连带影响 Token B；不支持 `BroadcastChannel` 时降级直连。
  - `notificationManager.ts` 与 `SseNotificationViewport.tsx`（**彻底解决 Sonner 原生队列无法置顶警报与展开全部的限制**）：
    - **显式受控队列与确定性排序**：SSE 5 级通知由 `SseNotificationManager` 独立维护并在 `SseNotificationViewport`（`fixed top-6 right-6 z-[100] w-[356px] max-w-[calc(100vw-2rem)]`）渲染，严格按权重排序：`alert (4) > warning (3) > progress (2) > success (1) = info (1)`，同权重按最新到达/更新优先；`alert` 恒定处于堆栈索引 0，绝不被后续 `info`/`success` 或常规 `notify.*` 挤下或隐藏；
    - **常驻区 Ant Design 风格双条件自动折叠 + 自动消失区永不折叠**：
      - `SseNotificationViewport` 将活跃卡片按类型拆分为**常驻通知区（`alert` > `warning` > `progress`）**与**自动消失通知区（`info` / `success`）**：
        - **自动消失通知区（`info` / `success`）**：**永不折叠**，始终自然纵向平铺展开呈现（受 `maxAutoDismissCount = 4` 防刷屏上限约束），避免实时到达的短消息被折叠错过；鼠标移入或键盘聚焦任一通知区域时同步暂停全部自动消失倒计时进度条，两者均离开后恢复计时；
        - **常驻通知区（`alert` / `warning` / `progress`）**：折叠判定逻辑参考 Ant Design v5 `notification`（`stack.threshold`）：默认折叠阈值 `COLLAPSE_THRESHOLD = 3`，并实时测量常驻区展开高度累加值 `totalPersistentExpandedHeight` 与可用视口高度（监听 `ResizeObserver` 与 `window.resize`）；仅当 `persistentItems.length > COLLAPSE_THRESHOLD || (persistentItems.length > 1 && totalPersistentExpandedHeight > availablePersistentHeight)` 时判定为 `shouldAutoCollapse = true`，否则常驻区自然保持全部卡片纵向展开；
      - 常驻区采用**连续 DOM 渲染全部活跃常驻卡片**并基于实测高度为每张卡片计算 `transform: translate3d(0, y, 0) scale(s)`、`opacity` 与 `zIndex`，对容器高度与每张卡片应用 `transition-[transform,opacity,height] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none`（尊重 `prefers-reduced-motion`），展开/收拢时独立合并 `hovered` 与 `focusedWithin` 交互状态，并在收拢过渡期间延迟释放上报高度直至 260ms 动画完成以保证下方 Sonner `<Toaster>` 全程零重叠。
    - **防刷屏淘汰保护与同 `id` 原地更新**：普通自动消失类（`info`/`success`）活跃上限默认 `4` 条，超出仅淘汰最旧普通卡片，**绝不淘汰任何 `alert`、`warning` 或 `progress`**；同 `id` 消息原地更新（如 `progress` 百分比推进 -> 终态 `success`/`warning`/`alert`），并立即按最新级别重新归位排序；
    - **与既有 Sonner `<Toaster>` 无重叠协同**：`SseNotificationViewport` 通过 `ResizeObserver`（附实测/估算高度回退）实时上报当前占用高度 `sseViewportHeight`（空态为 `0`），`AppProviders.tsx` 向既有 `<Toaster richColors position="top-right" offset={sseViewportHeight > 0 ? { top: sseViewportHeight + 36 } : undefined} mobileOffset={sseViewportHeight > 0 ? { top: sseViewportHeight + 28 } : undefined} />` 传递动态顶部偏移——无 SSE 卡片时 `<Toaster>` 保持既有默认位置，有 SSE 卡片时常规 `notify.*` 自动排在 SSE 堆栈下方且永不重叠或遮挡 `alert`，同时保持 `[data-sonner-toaster]` 既有契约与测试 100% 兼容。
  - `SseNotificationCard.tsx`：基于 Tailwind 语义化 CSS Token 与 `lucide-react` 图标的 5 级自定义卡片（明暗主题自适应、底部与计时器 100% 同步的倒计时进度条、确定/不确定任务进度条、`category` 来源短标签、经单斜杠安全路径校验的 `action` 站内跳转按钮、`warning`/`alert` 显式关闭按钮）；卡片标题栏/元信息区展示经 `src/common/utils/dateTime.ts` 新增 `formatTimeShort(createdAt)` 格式化的 24 小时制 `HH:mm` 消息时间（如 `20:58`，并附 `title={formatDateTime(createdAt)}` 悬停完整时间提示）。
  - `SseNotificationProvider.tsx` 与 `index.ts`：挂载在 `AppProviders.tsx`（`AuthProvider` 之内），监听 `status`/`token`/`sessionEpoch`/`user.id` 启停连接与清空旧会话残留卡片，并通过 React Context 暴露显式 `useSseTopic(topic, handler)` Hook（组件卸载自动清理）。

### 7. CLI 联调命令（`backend/app/command/SseTestPushCommand.php`）

- 继承 `Symfony\Component\Console\Command\Command`（命令名 `sse:test-push`），直接调用 `SseNotifier`（自动使用当前 `.env` 对应的隔离频道），支持 `--user` / `--broadcast`、5 种 `--level` 与可选扩展字段，以及 `--demo=task` 和 `--demo=all` 一键演示模式，不暴露任何 HTTP 调试端点。

## Risks / Trade-offs

- **[周期复核增加 Redis/DB 读开销] → Mitigation**：按 `(userId, tokenHash)` 去重后以 60s 周期只读核验，且优先命中现有 `RedisSessionStore` 令牌与 `UserContext` 缓存（无需每次全表查库），同时显式不触发滑动续期。
- **[存储瞬时故障时 fail-closed 引发短期重连潮] → Mitigation**：关闭连接时不下发 `session_revoked`（不触发登出），前端退避重连自带随机抖动（jitter）打散峰值，且存储恢复后由 `AuthMiddleware` 自动放行有效会话、精准拒绝失效会话。
- **[慢客户端或网络半开连接耗尽 Worker FD] → Mitigation**：单连接限制 `maxSendBufferSize`（64KB）并绑定 `onBufferFull` 立即 `destroy()`；超单用户上限淘汰直接 `destroy()`；优雅关闭配备 `1000ms` 超时强制 `destroy()` 兜底。
- **[共用 Redis 实例导致多环境串流] → Mitigation**：默认频道名自动拼入 `APP_ENV`、`REDIS_DATABASE` 与 `DB_DATABASE|APP_KEY` 哈希摘要，并支持 `SSE_REDIS_CHANNEL` 显式覆盖。
- **[HTTP/1.1 同域 6 连接限制与精准吊销冲突] → Mitigation**：多标签页复用作用域精确定义为「同源 + 同账号 + 同 Token」，既满足常规多标签页仅占 1 条连接，又保证不同 Token 会话精准吊销互不误伤。
- **[反向代理缓冲导致 SSE 事件卡顿] → Mitigation**：服务端显式输出 `X-Accel-Buffering: no` 与 `Cache-Control: no-cache, no-transform`，生产 Nginx 为 `/api/v1/sse/` 关闭 `proxy_buffering` 并配置大于心跳周期的 `proxy_read_timeout`。

## Migration Plan

1. **依赖安装**：在 `backend/` 安装 `workerman/redis`（无数据库 Phinx 迁移，无既有 API 破坏性变更）。
2. **环境变量与配置**：在 `backend/.env.example` 与 `backend/config/sse.php` 补充可选 SSE 配置项（含安全默认值与部署级自动隔离频道命名）。
3. **部署与反代**：生产 Nginx 对 `/api/v1/sse/` 配置 `proxy_http_version 1.1`、`proxy_set_header Connection ""`、`proxy_buffering off` 与 `proxy_read_timeout 120s`；多套环境若共用 Redis 且 `APP_ENV`/`REDIS_DATABASE`/`DB_DATABASE` 相同，务必为每套部署显式配置独立的 `SSE_REDIS_CHANNEL`。
4. **回滚策略**：无数据库变更；如需回滚仅需撤销路由、Bootstrap/依赖绑定与前端 Provider/Viewport 挂载即可平滑恢复，不影响既有业务模块与认证主链路。
