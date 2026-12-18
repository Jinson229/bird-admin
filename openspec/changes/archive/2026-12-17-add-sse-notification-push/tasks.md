# Tasks

## 1. 后端依赖与部署隔离配置准备

- [x] 1.1 在 `backend/composer.json` 引入官方异步 Redis 客户端 `workerman/redis`（兼容 `workerman/workerman` v5）并执行安装，验证 `composer.lock` 更新且 `Workerman\Redis\Client` 可正常自动加载。
- [x] 1.2 新增 `backend/config/sse.php` 并在 `backend/.env.example` 补充可选 SSE 环境变量（`SSE_REDIS_CHANNEL`、`SSE_HEARTBEAT_INTERVAL`、`SSE_SESSION_REVALIDATE_INTERVAL`、`SSE_PUBSUB_PROBE_INTERVAL`、`SSE_MAX_CONNECTIONS_PER_USER`、`SSE_MAX_SEND_BUFFER_SIZE`、`SSE_CLOSE_GRACE_TIMEOUT_MS`），实现部署级唯一默认频道名派生（纳入 `APP_ENV`、`REDIS_DATABASE` 与 `DB_DATABASE|APP_KEY` 哈希摘要），并编写 Pest 单元测试验证不同 `APP_ENV` / `REDIS_DATABASE` / `DB_DATABASE` 解析出互不冲突频道名且不跨环境串流。

## 2. 后端共享 SSE 推送基座与长连接安全治理（`backend/app/common/sse/` 与 `backend/app/common/auth/`）

- [x] 2.1 扩展 `backend/app/common/auth/AuthContext.php` 增加可选 `sessionVersion` 字段，并新增 `backend/app/common/auth/SessionRevalidatorInterface.php`（只读校验会话有效且不刷新滑动 TTL）；同步在 `RedisTokenAuthenticator` 鉴权时注入 `sessionVersion`，编写 Pest 单元测试验证 `AuthContext` 携带版本且向后兼容既有调用。
- [x] 2.2 实现 `SseLevel` 枚举与 `SsePayloadValidator`（无状态、禁用 `readonly`），完成 5 种级别、必填文本、`duration_ms`、`progress`（`0..100` 或 `null`）与单斜杠站内安全 `action.to` 校验以及 `id` / `Asia/Shanghai` ISO 8601 `created_at` 自动补齐，并编写 Pest 单元测试验证合法载荷与各类非法入参拒绝。
- [x] 2.3 实现 `SseConnectionInterface`（显式区分 `close()` 与 `destroy()`，含 `setMaxSendBufferSize`、`onBufferFull`、`onClose`）、`WorkermanSseConnection` 与 Worker 级 `SseConnectionHub`（记录 `userId`、`tokenHash`、`sessionVersion`；支持发送缓冲满立即 `destroy()`、超单用户上限淘汰立即 `destroy()`、优雅关闭宽限超时自动 `destroy()`、带版本边界 `min_valid_session_version` 与 `revoked_token_hashes` 的防误伤踢出、周期/恢复后去重 `revalidateAll` 与存储异常 fail-closed 直接 `destroy()` 且不下发 `session_revoked`），并编写 Pest 单元测试验证慢客户端缓冲满/超限/超时真实连接释放、迟到旧版本控制消息不误伤新会话、自然过期踢出与存储故障 fail-closed 行为。
- [x] 2.4 实现显式具名门面 `SseNotifier`（`pushToUser`、`pushToUsers`、`broadcast`、复用 `TransactionManager::afterCommit()` 的 `*AfterCommit` 方法、`revokeUserSessions`、`revokeTokenSessions` 与 `publishProbe`），并编写 Pest 单元测试验证事务提交后发布、回滚丢弃、环境隔离频道发布以及 Redis 发布异常隔离记录含 `X-Request-Id` 日志。
- [x] 2.5 实现 `SseSubscriberInterface`、`WorkermanRedisSubscriber`（严格仅调用 `workerman/redis` 公开 `subscribe`/`close` 接口并复用其原生自动重连/自动重订，不外挂重复重连循环或窥探内部连接属性）、`SseWorkerBootstrap`（接入 `backend/config/bootstrap.php`，注册全局心跳 `Timer`、周期会话复核 `Timer` 与公开频道 `probe` 恢复探测触发存量复核，CLI/测试环境安全跳过）与 `SseController`（在 `backend/config/route.php` 显式注册 `GET /api/v1/sse/notifications` 且 `auth_only => true`，输出精确 `Content-Type: text/event-stream`、`X-Accel-Buffering: no` 与 `X-Request-Id` 并发送 `connected` 首帧），编写 Pest 单元与 Feature 测试验证 401 拒绝、200 响应头、订阅恢复触发存量复核与 Arch Test 全量通过。

## 3. `system` 模块只读复核与带版本边界的实时会话吊销联动

- [x] 3.1 在 `backend/app/module/system/service/` 实现 `RedisSessionRevalidator`（实现 `SessionRevalidatorInterface` 并在 `backend/config/dependence.php` 绑定），只读校验令牌存在、账号启用与 `session_version` 匹配且绝不调用 `refreshTokenIfNeeded()`，存储不可用时抛 `ServiceUnavailableException`；更新 `RedisSessionStore::revokeAllForUser` 返回本次实际清理的旧令牌哈希集合，并在全部 8 类会话吊销路径（强制踢下线、禁用、重置密码、改密、删号、单端登出、自助下线单设备、一键下线他端）完成吊销后非阻断调用 `SseNotifier`，分别携带新的 `min_valid_session_version` + 旧 `revoked_token_hashes`（或 `account_terminated` / 精准 `token_hashes`）。
- [x] 3.2 补充 Pest 单元与 Feature 测试，覆盖：只读复核不延长令牌 TTL、有效/过期/禁用/版本不匹配与存储故障抛异常；全量吊销后用户立即重新登录且迟到控制消息绝不误伤新会话；单端登出与自助下线精准断开目标 `tokenHash` 而不影响其他设备；SSE 推送失败不改变原接口 HTTP 200 与吊销结果。

## 4. 后端本地联调 CLI 推送命令

- [x] 4.1 新增 `backend/app/command/SseTestPushCommand.php`（命令名 `sse:test-push`），支持 `--user` / `--broadcast`、5 种 `--level` 与可选扩展参数，以及 `--demo=task`（同 `id` 进度推进并切 `success`）和 `--demo=all`（全级别堆叠演示），并确保不暴露任何测试用 HTTP 路由。
- [x] 4.2 编写 Pest 单元测试覆盖 `sse:test-push` 的定向/广播发送、演示模式与缺失目标/非法参数返回非零退出码行为。

## 5. 前端共享 SSE 客户端与可控排序 5 级通知基座（`frontend/src/common/sse/`）

- [x] 5.1 实现 `types.ts`（Zod Schema 严格校验，禁用 `any`）与 `parser.ts`（增量 SSE 帧解析器，处理跨块拆包、多行 `data:` 与心跳注释），并编写 Vitest 单元测试验证合法帧解析、畸形载荷丢弃与异常隔离。
- [x] 5.2 实现 `client.ts`（基于 `fetch` ReadableStream 携带 `Authorization: Bearer <token>` 与 `X-Request-Id`、401 立即停止重连上报认证失效、非 401 断流含服务端 fail-closed 关闭按带抖动指数退避重连、`AbortController` 优雅断开）与 `tabCoordinator.ts`（基于纯 TS SHA-256 派生不可逆频道名，严格限定「同源 + 同账号 + 同 Token」复用 1 条连接、主 Tab 离场接管、不同 Token 彻底隔离频道互不影响与无 `BroadcastChannel` 降级直连），并编写 Vitest 单元测试验证重连、401 熔断、同 Token 选主接管与同账号不同 Token 精准吊销隔离。
- [x] 5.3 实现 `notificationManager.ts`、`SseNotificationCard.tsx` 与 `SseNotificationViewport.tsx`（基于 Tailwind CSS Token 与 `lucide-react`，不修改 `src/components/ui/` 纯净原语）：支持确定性优先级排序（`alert` > `warning` > `progress` > `success`/`info`，`alert` 恒定首位）、默认折叠与鼠标移入/聚焦展开**全部**活跃卡片（超视口高度容器内滚动）并暂停全部倒计时、`info`/`success` 底部倒计时进度条与悬停暂停同步、`progress` 同 `id` 原地刷新并无缝切换终态、`warning`/`alert` 常驻关闭且不受普通消息可视上限挤出、安全单斜杠站内 `action` 跳转，以及实时高度上报供 `<Toaster>` 动态纵向偏移协同。
- [x] 5.4 实现 `SseNotificationProvider.tsx`（含显式 `useSseTopic(topic, handler)` Hook）与 `index.ts` 导出面，接入 `frontend/src/app/providers/AppProviders.tsx`（联动 `AuthProvider` 的 `status`/`token`/`sessionEpoch`，将 `sseViewportHeight` 透传至真实 `<Toaster richColors position="top-right" offset={...} mobileOffset={...} />` 确保常规 `notify.*` 与 SSE 5 级卡片无重叠混排，收到 `session_revoked`/401/登出/切号时即时断开并清空旧会话卡片），编写 Vitest 真实 `<Toaster>` 混排集成测试验证 `alert` 置顶不被后续常规 `notify.success` 或普通 `info` 遮挡、超过 3 条卡片悬停展开全部可见、倒计时悬停暂停、登出切号隔离、`session_revoked` 即时退出及 `useSseTopic` 订阅回收。
- [x] 5.5 按 Ant Design 堆叠逻辑重构 `SseNotificationViewport.tsx` 折叠触发条件（活跃数 `<= 3` 且累计展开高度未超出窗口可用高度时保持自然展开，超过个数阈值或累计高度超出窗口可用高度含 `window.resize` 时才自动折叠）与连续 DOM 平滑过渡动画（以逐卡实测高度驱动 CSS `transform`/`opacity`/`height` 过渡，尊重 `prefers-reduced-motion`），并在 `dateTime.ts` 与 `SseNotificationCard.tsx` 补充 24 小时制 `HH:mm`（如 `20:58`）消息时间展示及完整时间提示，同步补充 Vitest 单元与真实 `<Toaster>` 混排回归测试。
- [x] 5.6 实现后端登录成功一次性 SSE 欢迎通知（在 `backend/app/common/sse/` 增加按 `tokenHash` 隔离的短 TTL 原子消费待发通知能力，`AuthService::login()` 非阻断登记 `success` 欢迎通知，`SseController::notifications()` 在 `connected` 后原子消费下发且刷新不重复），并移除前端 `LoginPage.tsx` 硬编码的 `notify.success('登录成功！欢迎回来')`，同步补充/更新 Pest 与 Vitest 测试。
- [x] 5.7 调整 `SseNotificationViewport.tsx` 将常驻类（`alert`/`warning`/`progress`）与自动消失类（`info`/`success`）分区排版：自动消失类永不折叠、始终自然展开平铺并保留悬停/聚焦暂停倒计时；常驻类保留 Ant Design 双条件自动折叠、连续 DOM 平滑动画、收拢期高度延迟释放与悬停/聚焦状态合并，同步更新 Vitest 单元与真实 `<Toaster>` 混排测试。

## 6. 跨端规范与质量门禁验收

- [x] 6.1 执行 OpenSpec 严格校验：`openspec validate add-sse-notification-push --strict`，确认所有变更规格与产物零告警通过。
- [x] 6.2 执行后端全量质量门禁：在 `backend/` 依次运行 `composer cs-fix`、`composer cs-check`、`composer analyse` 与 `composer test`（含 Architecture Tests），确认全部通过且无调试残留代码。
- [x] 6.3 执行前端全量质量门禁：在 `frontend/` 依次运行 `pnpm typecheck`、`pnpm lint`、`pnpm test` 与 `pnpm build`，确认无类型错误、无模块边界违规且构建成功。
