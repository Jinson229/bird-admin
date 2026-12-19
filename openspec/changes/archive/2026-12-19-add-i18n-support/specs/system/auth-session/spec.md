# system/auth-session Delta Specification

## ADDED Requirements

### Requirement: 认证与会话响应消息多语言化
`system` 认证与会话相关接口（登录、登出、个人资料、改密与在线会话管理）返回的错误提示、422 校验字段明细及业务冲突消息 MUST 按当前请求的 `Accept-Language` 返回对应简体中文或英文文案。

#### Scenario: 中英文请求下认证失败与校验失败返回对应语言提示
- **WHEN** 客户端分别携带 `Accept-Language: zh-CN` 与 `Accept-Language: en-US` 提交错误密码或空的 `current_password`
- **THEN** 两次请求分别返回 HTTP 401 或 HTTP 422 统一信封及 `X-Request-Id`
- **AND** `zh-CN` 请求返回简体中文 `msg`（及中文 `errors`），`en-US` 请求返回英文 `msg`（及英文 `errors`）

## MODIFIED Requirements

### Requirement: 管理员登录成功后通过后端 SSE 发送一次性欢迎通知
`system` 模块在 `AuthService::login()` 完成认证与令牌签发后，MUST 非阻断地通过共享 SSE 基座为本次签发令牌登记一条短 TTL 一次性 `success` 级别登录欢迎通知（按本次登录请求协商的语言生成对应中/英文 `title`、`content` 与 `category`），由客户端进入后台建立 SSE 长连接时立即送达并消费即焚；若登记过程遇 Redis 异常，MUST 隔离记录含 `X-Request-Id` 的错误日志而不阻断登录接口返回 HTTP 200。

#### Scenario: 登录成功后首次建立 SSE 连接收到后端推送的登录欢迎通知
- **WHEN** 管理员携带 `Accept-Language: zh-CN` 或 `Accept-Language: en-US` 通过 `POST /api/v1/auth/login` 登录成功，随后前端进入后台并携带该新令牌建立 `GET /api/v1/sse/notifications` 连接
- **THEN** 后端在登录阶段按本次登录请求语言为该令牌哈希登记一次性 `success` 欢迎通知（中文如「登录成功 / 欢迎回来，…」，英文如 `Login Successful / Welcome back, ...`），SSE 建连后立即向该会话下发该通知帧
- **AND** 若登录登记待发通知时 Redis 临时不可用，登录接口仍按既有契约返回 HTTP 200 与有效令牌，不中断登录主流程
