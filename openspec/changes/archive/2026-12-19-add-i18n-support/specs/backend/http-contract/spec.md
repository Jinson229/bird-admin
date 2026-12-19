# backend/http-contract Delta Specification

## MODIFIED Requirements

### Requirement: 统一异常渲染与框架异常适配
全局异常处理器 MUST 显式适配自研异常与 Webman 框架异常（包含页面未找到、记录未找到与参数类型异常），绝不沿用框架默认返回 HTTP 200 或 HTML 的渲染逻辑，按当前请求语言输出兜底错误消息与响应头 `Content-Language`，且在非调试模式下严禁暴露堆栈、源码路径或 SQL 细节。

#### Scenario: 框架抛出页面未找到异常时返回真实 HTTP 404
- **WHEN** 路由未匹配触发框架 `PageNotFoundException`（无论请求是否携带 `Accept: application/json`）
- **THEN** 异常处理器返回真实 HTTP 404 状态码（而非 HTTP 200 或 500）、按请求语言本地化的标准 `{ code, msg, data: null }` 信封及响应头 `X-Request-Id` 与 `Content-Language`

#### Scenario: 生产模式捕获未预期系统异常
- **WHEN** 调试模式关闭且处理器抛出未捕获的内部异常
- **THEN** 系统返回 HTTP 500 统一 JSON 响应，仅包含按当前请求语言本地化且脱敏后的通用错误消息与非零错误码
- **AND** 响应体不包含堆栈跟踪、服务器文件路径或 SQL 语句

#### Scenario: 异常响应保留 X-Request-Id 响应头
- **WHEN** 任意请求在中间件执行前或执行后因异常进入全局异常处理器
- **THEN** 返回的错误响应头仍包含透传或新生成的 `X-Request-Id` 与规范化 `Content-Language`

### Requirement: 可选跨域策略与响应头暴露
后端 HTTP 层 MUST 支持通过环境变量按需启用受控跨域策略：当配置允许来源白名单时正确响应 `OPTIONS` 预检请求、放行认证、链路与语言协商请求头并暴露 `X-Request-Id` 与 `Content-Language` 响应头；默认同源反代模式下不输出宽松通配跨域头。

#### Scenario: 配置允许来源后的跨域预检与响应头暴露
- **WHEN** 配置了允许来源白名单且浏览器发起携带 `Origin` 的 `OPTIONS` 预检或实际 API 请求
- **THEN** 系统返回匹配的 `Access-Control-Allow-Origin`、允许 `Authorization`/`Content-Type`/`X-Request-Id`/`Accept-Language` 请求头，并通过 `Access-Control-Expose-Headers` 显式暴露 `X-Request-Id` 与 `Content-Language`

#### Scenario: 未启用跨域白名单时的默认行为
- **WHEN** 未配置跨域允许来源白名单
- **THEN** 系统不返回 `Access-Control-Allow-Origin: *` 等宽松跨域头，遵循同源代理部署安全基线

### Requirement: 原生 #[AuditLog] 注解驱动的全程非阻断操作审计中间件
后端共享基座 MUST 提供 PHP 8.5 原生属性 `#[AuditLog]`（方法级与类级，支持 `action`/`enabled`/`recordQuery`/`recordBody`/`redactFields`，`action` 推荐使用跨语言稳定的语义英文标识键如 `system.user.create`）、含个人敏感字段的公共递归脱敏方法 `SensitiveDataProcessor::redact()` 与挂载于 `AuthMiddleware` 和 `PermissionMiddleware` 之间的 `OperationAuditMiddleware`；启动期预解析路由回调注解，适配真实 Webman `App::getCallback()` 响应与 `Response::exception()` 链路，全程非阻断派发 `HttpOperationCompletedEvent`。

#### Scenario: 按方法级 > 类级 > 写操作默认兜底优先级决定审计策略及未匹配路由处理
- **WHEN** 已认证客户端访问贴有方法级 `#[AuditLog]`、类级 `#[AuditLog(enabled: false)]`、`recordQuery: false`、`recordBody: false`、显式开启的 `GET` 注解接口、未贴注解的写/读接口，或访问未匹配路由（404）/方法不允许（405）
- **THEN** 贴有 `enabled: false` 的接口、未贴注解的 `GET` 接口与未匹配路由（无路由回调）不派发操作审计事件；其余命中规则的请求按优先级解析稳定 `action_label` 并派发 `HttpOperationCompletedEvent`（`recordQuery: false` 时 `request_query` 记 `null`，`recordBody: false` 时 `request_body` 记 `null`）

#### Scenario: 真实 Webman 中间件链中通过 Response::exception() 捕获 403/404/409/422/500 并保真脱敏截断
- **WHEN** 在真实 `App::getCallback()` 执行链中请求体含 `password`/`token`/`email`/`phone` 或 `redactFields` 指定字段（含深层嵌套）、超长载荷（> 8192 字节），或下游因 403/404/409/422/500 被框架转换为错误响应
- **THEN** 中间件从 `Response` 及 `Response::exception()` 准确提取 `http_status`、`response_code` 与脱敏 `error_message`（非业务异常统一记 `'Internal Server Error'` 不泄 SQL/堆栈）；先递归脱敏再收缩/包装为严格 `<= 8192` 字节（含 `_truncated` 标记）的合法 JSON 字符串

#### Scenario: 审计准备、非法 UTF-8 编码、事件派发或错误日志异常绝不覆盖原业务响应
- **WHEN** 请求携带非法 UTF-8 查询参数（如 `?q=%FF`）、JSON 编码失败、审计监听器抛异常或错误日志写入自身抛异常
- **THEN** 整个审计准备与派发链路的全程隔离保护确保原业务 HTTP 响应（或原业务异常）原样返回给客户端，不被审计故障改写为 500
