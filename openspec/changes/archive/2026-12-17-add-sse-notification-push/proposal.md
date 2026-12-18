# Proposal

## Why

管理后台后续将接入异步队列长任务（如批量导出、批处理导入）、系统预警/警报以及业务订阅动态（如 SPI 广告媒体订阅推送），但目前缺乏服务端到浏览器的实时单向推送通道与分级通知渲染体系，用户无法在任务进度更新、完成或异常告警时获得即时感知，且被强制下线/吊销的在线会话也需等待下一次 HTTP 请求才能触发 401 退出。现在在共享基座层一次性封装轻量化 SSE 消息推送与分级通知能力，能够让所有未来业务模块与异步队列进程以统一契约向在线管理员推送消息，同时补齐实时会话吊销断开与长连接会话有效性复核闭环。

## What Changes

- **后端 SSE 实时推送基座（`backend/app/common/sse/` 与 `backend/app/common/auth/`）**：
  - 引入官方异步客户端 `workerman/redis`，通过薄订阅适配器严格复用其公开 API 与原生自动重连/自动重订能力，在 `backend/config/bootstrap.php` 注册 Worker 启动期引导类，使每个 Webman HTTP Worker 维护单条非阻塞 Redis Pub/Sub 异步订阅连接；默认频道名采用部署级环境隔离命名（纳入 `APP_ENV`、`REDIS_DATABASE` 与部署指纹，避免同 Redis 实例下多环境串流）。
  - 在 `backend/app/common/auth/` 新增 `SessionRevalidatorInterface`（由 `system` 实现并绑定），使 `SseConnectionHub` 在长连接生命周期内既支持周期性会话有效性复核（只读核验且不滑动续期令牌 TTL），也在 Pub/Sub 通道探测恢复后立即全量复核存量连接，遇底层会话存储不可用时 fail-closed 立即关闭连接促发前端受控重连鉴权。
  - 封装 `SseConnectionHub`（Worker 级连接索引，记录 `userId`、`tokenHash` 与 `sessionVersion`；支持按令牌哈希或版本边界 `min_valid_session_version` 精准吊销以防迟到控制消息误伤新登录会话；设置单连接发送缓冲上限、缓冲满立即 `destroy()`、单用户上限淘汰立即 `destroy()` 以及优雅关闭超时强制 `destroy()` 兜底释放真实 FD）与 `SseNotifier`（显式具名发布门面：`pushToUser`、`pushToUsers`、`broadcast`、对应的 `*AfterCommit` 事务提交后发布方法，以及带版本边界与令牌哈希集合的 `revokeUserSessions` / `revokeTokenSessions`）。
  - 在 `backend/config/route.php` 显式注册仅需登录即可访问的 `GET /api/v1/sse/notifications`（`auth_only => true`），复用现有 `RequestIdMiddleware`、`CorsMiddleware`、`AuthMiddleware` 与 `PermissionMiddleware`，输出标准 SSE 响应头与 Workerman 原生 `ServerSentEvents` 帧。
  - 在 `backend/app/command/` 新增开发联调 CLI 命令 `sse:test-push`，支持推送 5 种级别通知与一键演示长任务进度推进及多卡片折叠场景，不暴露任何调试 HTTP 接口。
- **前端 SSE 订阅与 5 级通知渲染基座（`frontend/src/common/sse/`）**：
  - 封装基于 `fetch` ReadableStream 的 SSE 流式客户端：自动注入 `Authorization: Bearer <token>` 与 `X-Request-Id`，支持指数退避重连、401 与 `session_revoked` 控制事件立即联动现有认证会话失效并跳转 `/login`，并在账号登出或切换时立即中断连接且清空旧会话残留卡片。
  - 封装基于 `BroadcastChannel` 的多标签页选主复用机制，作用域严格限定为**同源、同账号且同 Token**（以不可逆令牌哈希派生频道名，不同 Token 独立建连与隔离，避免精准吊销单一会话时连带登出同账号另一有效会话；不支持 `BroadcastChannel` 时降级为独立连接）。
  - 定义 5 种正交通知级别（`info`、`success`、`progress`、`warning`、`alert`）及可选扩展字段（`id`、`category`、`topic`、`duration_ms`、`progress`、`action`、`created_at`），每张卡片均展示基于 `created_at` 格式化的 `HH:mm`（如 `20:58`）消息时间：
    - `info` / `success`：延迟自动消失，附带底部倒计时进度条与鼠标悬停暂停；受自动消失可视上限约束防止高频订阅（如 SPI 广告媒体推送）刷屏。
    - `progress`：常驻任务进度卡片，支持按稳定 `id` 原地刷新进度百分比并无缝切换为 `success` / `warning` / `alert` 终态。
    - `warning`（预警类）与 `alert`（警报类）：不自动消失、需用户显式点击关闭且不受普通自动消失消息挤出；`alert` 具备最高视觉权重并始终置顶。
  - 采用可控排序的右上角 `SseNotificationViewport` 托管 SSE 5 级卡片，并与既有 Sonner `<Toaster>` 通过动态纵向偏移协同排版（零重叠）：实现严格的优先级排序（`alert` 恒定置顶不被后续普通提示覆盖）；将通知划分为**常驻通知区（`alert` / `warning` / `progress`）**与**自动消失通知区（`info` / `success`）**：自动消失类消息**永不折叠**、始终自然平铺呈现（保留鼠标移入或键盘聚焦暂停倒计时），避免错过实时短消息；常驻类消息参考 Ant Design `notification` 折叠逻辑，仅当常驻卡片数超过折叠阈值（默认 3 条）或累计高度超过窗口可用高度时自动折叠，展开与折叠通过连续 DOM 与 CSS 过渡实现平滑动画，鼠标移入或聚焦展开**全部**常驻卡片。
  - 提供 `useSseTopic(topic, handler)` Hook，供业务页面按需监听特定业务主题消息以执行局部刷新等扩展逻辑。
- **实时会话吊销与登录欢迎通知联动（`backend/app/module/system/` 与 `frontend/src/modules/system/pages/LoginPage.tsx`）**：
  - 在 `AuthContext` 携带当前会话的 `sessionVersion`，并实现 `SessionRevalidatorInterface` 供长连接周期与重连后只读复核；
  - 在 `system` 模块现有全部会话吊销路径完成 Redis 吊销后，非阻断调用 `common/sse` 下发携带版本边界（`min_valid_session_version`）或精确 `token_hashes` 的 `session_revoked` 控制信号并关闭受影响会话的 SSE 连接，确保迟到控制消息绝不误伤吊销后重新登录的新会话；
  - 在 `AuthService::login()` 登录签发令牌成功后，非阻断为该 `tokenHash` 登记一条短 TTL 一次性 `success` 级别登录欢迎 SSE 通知，由 `SseController` 在首次建连发送 `connected` 后原子消费下发（刷新或重连不重复），同时移除前端 `LoginPage.tsx` 硬编码的 `notify.success` 登录提示。

## Capabilities

### New Capabilities
- `backend/sse-push`: 定义后端共享基座的 SSE 长连接端点契约、部署级隔离的跨进程 Pub/Sub 投递、长连接周期与订阅恢复后会话复核、慢客户端缓冲满与超时强制释放 FD、统一通知与版本边界控制帧协议、`SseNotifier` 发布与事务提交后推送语义，以及 `sse:test-push` CLI 联调命令行为。
- `frontend/sse-notification`: 定义前端共享基座的 SSE 流式订阅客户端、Bearer 鉴权与会话生命周期联动、同源同账号同 Token 的 `BroadcastChannel` 多标签页共享连接与不同 Token 隔离、5 级通知卡片（含 `HH:mm` 消息时间、自动消失倒计时进度条、悬停暂停、长任务原地进度更新、预警/警报常驻保护与严格置顶排序、参考 Ant Design 逻辑的超个数/超窗口高度自动折叠与平滑展开折叠动画、与常规 Toast 协同无重叠排版）以及 `useSseTopic` 主题订阅能力。

### Modified Capabilities
- `system/auth-session`: 扩展现有会话吊销与强制下线契约，在会话吊销完成后非阻断地通过 SSE 控制通道向被吊销会话发送携带版本边界或精确令牌哈希集合的 `session_revoked` 信号并关闭对应长连接（确保不误伤随后重新登录的新会话），同时提供只读不续期的会话有效性复核能力供长连接兜底校验。

## Impact

- **后端影响边界**：
  - 共享基座 `backend/app/common/sse/`（新增，Layer 0，不反向依赖任何业务/核心模块）与 `backend/app/common/auth/`（新增 `SessionRevalidatorInterface`，`AuthContext` 新增可选 `sessionVersion`）；
  - 基座 CLI 命令 `backend/app/command/SseTestPushCommand.php`（新增）；
  - 启动与路由配置：`backend/config/route.php`（新增显式 `GET /api/v1/sse/notifications`，`auth_only => true`）、`backend/config/bootstrap.php`（新增 Worker 异步订阅引导）、`backend/config/dependence.php`（绑定 `SessionRevalidatorInterface`）、`backend/config/sse.php`（新增环境变量驱动的 SSE 与部署级频道隔离配置）；
  - 核心模块 `backend/app/module/system/`（单向调用 `app/common/sse/` 发布会话吊销控制信号并实现 `SessionRevalidatorInterface`，不新增模块间 `requires`，不修改对外 `api/` 或 `event/`，不新增权限码）；
  - 新增 Composer 依赖：`workerman/redis`；
  - 数据库迁移：**无**（纯实时推送基座，不建通知表）。
- **前端影响边界**：
  - 共享基座 `frontend/src/common/sse/`（新增，不反向依赖任何 `src/modules/*`）；
  - 现有基座接入点：`frontend/src/app/providers/AppProviders.tsx`（挂载 `SseNotificationProvider`、`SseNotificationViewport` 并以动态 `offset` 协同 `<Toaster>` 无重叠排版）、`frontend/src/common/auth/AuthProvider.tsx`（如有需要补充显式会话失效通知回调供 `session_revoked` 即时登出）；
  - 业务模块 `frontend/src/modules/system/pages/LoginPage.tsx`：移除前端硬编码的 `notify.success('登录成功！欢迎回来')`，登录成功提示改由后端 SSE 推送驱动；其余业务模块无强制改动（保持向后兼容，后续可按需使用 `useSseTopic`）；
  - 依赖变更：无新增第三方 npm 依赖（复用现有 `sonner`、`lucide-react`、`zod`、`@base-ui/react` 与 Tailwind CSS Token）。
- **契约与鉴权变更**：
  - 新增 1 条仅需登录即可访问的流式路由 `GET /api/v1/sse/notifications`（`auth_only => true`，未认证仍返回既有 401 统一 JSON 错误信封与 `X-Request-Id`；建连成功后返回 `text/event-stream` 流）；
  - 不变更既有 JSON 信封 `{ code, msg, data }`、分页结构或任何权限码定义。
