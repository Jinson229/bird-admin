# backend/http-contract Specification

## Purpose

定义后端 HTTP 层的显式路由安全、默认拒绝认证授权基线、统一 JSON 响应与含框架 404/405 适配的异常处理契约、响应头链路标识、可选跨域策略、数据序列化规范、敏感日志脱敏及健康检查探针，为所有业务模块与前端提供一致且可预测的接口行为。

## Requirements

### Requirement: 禁用默认路由与显式路由注册
后端 HTTP 服务 MUST 禁用框架默认自动路由，所有对外可访问接口 MUST 通过模块路由文件或基座显式注册，防止任意请求绕过路由级鉴权中间件直接访问控制器方法。

#### Scenario: 访问未显式注册的控制器默认路径
- **WHEN** 客户端直接请求某个控制器的默认推导路径（如 `/index/index`）或任意不存在路径
- **THEN** 系统拒绝分发并返回真实 HTTP 404 状态码与统一 JSON 错误信封
- **AND** 响应头包含 `X-Request-Id`

#### Scenario: 访问已注册路径但不支持的 HTTP 方法
- **WHEN** 客户端使用未注册的 HTTP 方法（如 `POST /api/v1/health`）访问已注册路径
- **THEN** 系统返回真实 HTTP 405 状态码与统一 JSON 错误信封及响应头 `X-Request-Id`

#### Scenario: 访问已显式注册的接口路径
- **WHEN** 客户端请求在路由表中显式注册的方法与路径
- **THEN** 系统按该路由配置的完整中间件链与处理器执行请求

### Requirement: 默认拒绝的认证与权限码授权机制
除在路由定义中显式标记为公开的接口外，所有业务接口 MUST 默认执行认证与权限码授权检查，并将认证身份上下文仅绑定于当前请求生命周期内，不产生跨请求状态污染。

#### Scenario: 未认证请求访问受保护接口
- **WHEN** 客户端未携带有效认证凭证请求非公开接口
- **THEN** 系统拦截请求并返回 HTTP 401 统一 JSON 错误响应

#### Scenario: 已认证但缺少所需权限码
- **WHEN** 已认证客户端请求声明了权限码（格式 `<module>:<resource>:<action>`）的接口但当前身份不含该权限码
- **THEN** 系统拦截请求并返回 HTTP 403 统一 JSON 错误响应

#### Scenario: 请求显式标记为公开的接口
- **WHEN** 未认证客户端请求已显式标记为公开的路由
- **THEN** 系统放行该请求进入对应处理器

#### Scenario: 连续请求之间认证上下文完全隔离
- **WHEN** 同一常驻内存 Worker 进程连续处理来自用户 A 与用户 B 的两个请求
- **THEN** 第二个请求读取到的认证上下文仅属于用户 B，不残留用户 A 的任何身份数据

### Requirement: 统一 JSON 响应信封与响应头 X-Request-Id
所有 JSON 接口响应 MUST 遵循 `{ code, msg, data }` 信封结构（成功时 `code` 为 `0`），并将 `X-Request-Id` 置于 HTTP 响应头而非 JSON 响应体中。

#### Scenario: 请求成功且未传入 X-Request-Id
- **WHEN** 客户端发起合法请求且请求头不包含 `X-Request-Id`
- **THEN** 响应状态码为 HTTP 200，JSON 体包含 `code: 0`、`msg` 与 `data` 且不包含 `request_id` 字段
- **AND** 响应头包含新生成的非空 `X-Request-Id`

#### Scenario: 客户端传入合法 X-Request-Id
- **WHEN** 客户端在请求头携带合法格式的 `X-Request-Id`
- **THEN** 系统在响应头原样透传该 `X-Request-Id` 并写入本次请求日志上下文

#### Scenario: 参数校验失败返回 HTTP 422 与字段级明细
- **WHEN** 请求参数未通过校验器校验
- **THEN** 系统返回 HTTP 422 JSON 响应，包含非零 `code`、`msg`、`data: null` 及按字段归类的 `errors` 明细对象
- **AND** 响应头包含 `X-Request-Id`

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

### Requirement: 响应数据序列化规范
响应序列化层 MUST 保证日期时间、大整数标识与空值输出的一致性：日期时间格式化为带 `Asia/Shanghai` 时区的 ISO 8601 字符串，超出 JavaScript 安全整数范围（`> 9007199254740991`）的整型 ID 转为字符串，空值显式输出 `null`。

#### Scenario: 序列化日期时间、大整数 ID 与 null 字段
- **WHEN** 响应数据包含时间对象、值为 `9007199254740993` 的 ID 以及值为 `null` 的可选字段
- **THEN** 时间输出为带 `+08:00` 偏移的 ISO 8601 字符串，该大整数 ID 输出为字符串 `"9007199254740993"`，可选字段显式输出 `null`

### Requirement: 环境变量驱动配置与日志敏感字段脱敏
应用运行所需的密钥、数据库与 Redis 凭证 MUST 从环境变量读取；日志处理器 MUST 在写入日志前递归脱敏敏感字段，防止凭证与个人隐私以明文落盘。

#### Scenario: 日志上下文包含敏感字段
- **WHEN** 日志条目上下文包含 `password`、`token`、`access_token`、`secret` 或 `authorization` 字段（不区分大小写）
- **THEN** 日志处理器在输出前将对应字段值替换为掩码占位符（如 `***`），且保留非敏感上下文与 `X-Request-Id`

### Requirement: 显式公开健康检查探针
后端基座 MUST 提供显式注册且显式公开的 `GET /api/v1/health` 探针接口，用于验证路由分发、统一 JSON 响应信封、序列化规范与 `X-Request-Id` 中间件链路正常工作。

#### Scenario: 请求健康检查接口成功
- **WHEN** 客户端发送 `GET /api/v1/health` 请求（无需认证凭证）
- **THEN** 系统返回 HTTP 200 与 `{ code: 0, msg: "ok", data: { status: "ok", timestamp: "<ISO-8601>" } }`
- **AND** 响应头包含 `X-Request-Id`

### Requirement: 数据范围守卫查询过滤与写入部门校验
后端认证基座 `DataScopeGuard` MUST 在既有单条资源归属校验（`assertOwnerOrScope`）基础上，提供显式 Query Builder 列表过滤入口（`applyToQuery`）与写入目标部门范围校验入口（`assertDeptAllowed`），统一支撑 5 档数据权限在列表、单条详情与写操作上的强一致执行。

#### Scenario: applyToQuery 按 5 档数据范围注入显式分组条件
- **WHEN** 列表查询调用 `DataScopeGuard::applyToQuery($query, $auth, $deptColumn, $ownerColumn)`
- **THEN** 超级管理员或 `data_scope.all === true` 不追加过滤；具备非空 `dept_ids` 时追加显式分组条件 `($deptColumn IN (dept_ids) OR $ownerColumn = userId)`；仅本人（`self_only`）时限定 `$ownerColumn = userId`

#### Scenario: assertDeptAllowed 校验写操作目标归属部门防越权
- **WHEN** 非超管且非 `ALL` 数据范围的管理员尝试将资源写入不在自身 `dept_ids` 内的目标部门或尝试将部门置空（`null`）
- **THEN** `DataScopeGuard::assertDeptAllowed()` 抛出 HTTP 403 `ForbiddenException`；超级管理员、拥有 `all === true` 或目标部门在授权 `dept_ids` 内时放行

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
