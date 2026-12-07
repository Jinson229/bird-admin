# Spec Delta

## ADDED Requirements

### Requirement: 原生 #[AuditLog] 注解驱动的全程非阻断操作审计中间件
后端共享基座 MUST 提供 PHP 8.5 原生属性 `#[AuditLog]`（方法级与类级，支持 `action`/`enabled`/`recordQuery`/`recordBody`/`redactFields`）、含个人敏感字段的公共递归脱敏方法 `SensitiveDataProcessor::redact()` 与挂载于 `AuthMiddleware` 和 `PermissionMiddleware` 之间的 `OperationAuditMiddleware`；启动期预解析路由回调注解，适配真实 Webman `App::getCallback()` 响应与 `Response::exception()` 链路，全程非阻断派发 `HttpOperationCompletedEvent`。

#### Scenario: 按方法级 > 类级 > 写操作默认兜底优先级决定审计策略及未匹配路由处理
- **WHEN** 已认证客户端访问贴有方法级 `#[AuditLog]`、类级 `#[AuditLog(enabled: false)]`、`recordQuery: false`、`recordBody: false`、显式开启的 `GET` 注解接口、未贴注解的写/读接口，或访问未匹配路由（404）/方法不允许（405）
- **THEN** 贴有 `enabled: false` 的接口、未贴注解的 `GET` 接口与未匹配路由（无路由回调）不派发操作审计事件；其余命中规则的请求按优先级解析 `action_label` 并派发 `HttpOperationCompletedEvent`（`recordQuery: false` 时 `request_query` 记 `null`，`recordBody: false` 时 `request_body` 记 `null`）

#### Scenario: 真实 Webman 中间件链中通过 Response::exception() 捕获 403/404/409/422/500 并保真脱敏截断
- **WHEN** 在真实 `App::getCallback()` 执行链中请求体含 `password`/`token`/`email`/`phone` 或 `redactFields` 指定字段（含深层嵌套）、超长载荷（> 8192 字节），或下游因 403/404/409/422/500 被框架转换为错误响应
- **THEN** 中间件从 `Response` 及 `Response::exception()` 准确提取 `http_status`、`response_code` 与脱敏 `error_message`（非业务异常统一记 `'Internal Server Error'` 不泄 SQL/堆栈）；先递归脱敏再收缩/包装为严格 `<= 8192` 字节（含 `_truncated` 标记）的合法 JSON 字符串

#### Scenario: 审计准备、非法 UTF-8 编码、事件派发或错误日志异常绝不覆盖原业务响应
- **WHEN** 请求携带非法 UTF-8 查询参数（如 `?q=%FF`）、JSON 编码失败、审计监听器抛异常或错误日志写入自身抛异常
- **THEN** 整个审计准备与派发链路的全程隔离保护确保原业务 HTTP 响应（或原业务异常）原样返回给客户端，不被审计故障改写为 500
