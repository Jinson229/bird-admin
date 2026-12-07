# Design

## Context

本变更作为第三阶段（Change 3）落地全新 `ops` 运维核心模块（`backend/app/module/ops/` 与 `frontend/src/modules/ops/`）及共享基座的 PHP 8.5 原生 `#[AuditLog]` 操作审计中间件，实现项目首个跨模块单向依赖协作闭环（`ops [core] -> system [core] -> common [Layer 0]`）。动机与范围见 `proposal.md`，外部行为契约见 `specs/` 下 3 份规范文件。

经核查本地 `backend/vendor/workerman/webman-framework/src/App.php:440-473` 与 `920-930`：
- Webman 在进入任意中间件之前已赋值 `$request->controller`、`$request->action` 与 `$request->route`；
- Webman 的 `App::getCallback()` 在每一层中间件与最内层控制器外均包有 `try/catch -> static::exceptionResponse($e, $request)`，并将原始异常挂载到 `Response::exception($e)` 上，外层中间件正常收到的是转换后的错误 `Response`（而非抛出异常）。本设计完全对齐该真实运行机制。

## Goals / Non-Goals

**Goals:**
- 通过 PHP 8.5 原生属性 `#[AuditLog]`（方法级 > 类级 > 写操作默认兜底）与启动期一次性只读预解析，实现零第三方依赖、请求热路径零反射开销、完全显式可静态追踪的操作审计。
- 对齐真实 Webman `App::getCallback()` 与 `Response::exception()` 执行链，并在审计数据构造、非法 UTF-8 编码、事件派发及错误日志写入全链路实施非阻断隔离。
- 保证审计表时间列全库统一 `created_at`，严格隔离列表摘要与详情载荷防越权，先递归脱敏（含个人敏感字段）再输出严格 `<= 8192` 字节的合法 JSON 字符串。
- 明确服务监控探活前置条件（认证前 fail-closed vs 认证后限时降级）、耗时预算、Worker/整机指标口径与包含 `ops` 菜单/角色关联/RBAC 版本在内的完整回滚方案。

**Non-Goals:**
- 不在本变更中实现数据字典、系统参数配置、受控缓存清理或邮件/队列日志（留作后续独立切片）。
- 不提供审计日志的前端修改或单条删除接口（保障审计完整性）。
- 不引入 ORM、`readonly`、魔术方法代理或业务层闭包滥用。

## Decisions

### 1. PHP 8.5 原生 `#[AuditLog]`、启动期预解析与真实 Webman `OperationAuditMiddleware`

- **原生注解类**：`backend/app/common/audit/AuditLog.php`（零 `readonly`、`#[Attribute(Attribute::TARGET_METHOD | Attribute::TARGET_CLASS)]`）：
  ```php
  #[Attribute(Attribute::TARGET_METHOD | Attribute::TARGET_CLASS)]
  final class AuditLog
  {
      public string $action;
      public bool $enabled;
      public bool $recordQuery;
      public bool $recordBody;
      /** @var list<string> */
      public array $redactFields;
      ...
  }
  ```
- **启动期预解析与确定性优先级**：
  - `ModuleRegistry::registerRoutes()` 在 Worker 启动期加载路由后，遍历每个 `[Controller::class, 'method']` 回调，使用 PHP 原生 `ReflectionMethod` / `ReflectionClass` 按 **方法级 `#[AuditLog]` > 类级 `#[AuditLog]`** 预解析并冻结至只读映射 `array<string, AuditLog|null>`，暴露 `ModuleRegistry::auditLogFor(string $controller, string $action): ?AuditLog` 供请求热路径 $O(1)$ 查表；
  - 对测试中未走 `registerRoutes()` 的单条路由，中间件回退经 `$request->route->getCallback()` 解析（绝不持有请求级可变属性）。
- **中间件位置、未匹配路由处理与真实 `Response::exception()` 链路**：
  - `backend/config/middleware.php` 顺序：`RequestIdMiddleware → CorsMiddleware → AuthMiddleware → OperationAuditMiddleware → PermissionMiddleware`；
  - 跳过条件：
    1. 未匹配到实际路由回调（`$request->route === null`，如 404/405 走 `FallbackHandler`）或无 `AuthContext::current()` → 直接透传不写操作日志；
    2. 命中 `#[AuditLog]` 且 `$attr->enabled === false` → 直接透传跳过（如 `AuthController::login/logout`）；
    3. 未贴 `#[AuditLog]` 且 HTTP 方法不属于写操作（`POST`/`PUT`/`PATCH`/`DELETE`）→ 直接透传跳过。
  - **状态与异常提取（适配真实 `App::getCallback()`）**：
    - 进入中间件前记录 `$startedAtNs = hrtime(true)`；
    - 调用 `$response = $handler($request)`：
      - **主路径（真实 Webman `App::getCallback()`）**：框架内层已把 `PermissionMiddleware`(403)、`Validator`(422)、`NotFoundException`(404)、`ConflictException`(409) 或 `500` 异常转为 `Response` 并写入 `$response->exception()`：
        - `http_status = $response->getStatusCode()`；
        - 若 `$caught = $response->exception()` 非空：
          - 若 `$caught instanceof BusinessException`：`response_code = $caught->errorCode()`、`error_message = mb_strcut(trim($caught->getMessage()), 0, 255, 'UTF-8')`；
          - 否则（框架异常或未预期异常）：`http_status === 404` 记 `'Resource not found'`、`405` 记 `'Method not allowed'`、`>= 500` 强制记 `'Internal Server Error'`（绝不落盘 SQL/堆栈），`response_code` 优先取响应 JSON 信封中的整型 `code`，缺省为 `$httpStatus * 100`；
        - 若 `$response->exception()` 为空：安全解析响应 JSON 信封（失败不抛错），取 `code`（默认 `0`），当 `$httpStatus >= 400` 且 `msg` 为字符串时截断 `<= 255` 记入 `error_message`；
      - **兜底路径（兼容直接抛异常的隔离单测管道）**：外层 `try/catch (Throwable $thrown)` 按同等规则提取状态码与脱敏 `error_message`，执行全程隔离的审计派发后**原样 `throw $thrown`**，确保永不吞掉业务异常！
- **全程非阻断保护（覆盖数据准备 + 非法 UTF-8 + 脱敏 + 编码 + 派发 + 失败日志自身）**：
  - 整个 `recordAudit(...)` 方法由顶层 `try { ... } catch (Throwable $auditErr) { ... }` 全包裹；
  - 内部记录审计失败告警的 `Log::error(...)` 再包一层独立 `try/catch (Throwable)`，保证即使日志通道不可用、请求参数含 `?q=%FF` 非法 UTF-8 或数据库超时，也**绝不改变或覆盖原始业务 `Response` 或原始业务异常**；
  - 失败告警日志仅允许写入白名单安全字段与预定义安全错误分类：`event`、`request_id`、`user_id`、`method`、`path`、`route_name`、`exception_class`、`error_category`（严禁将原始 `$exception->getMessage()`、SQL、绑定参数、请求体或凭据写入失败日志）。

### 2. 敏感字段脱敏与严格 <= 8192 字节合法 JSON 截断契约

- **公共递归脱敏方法**：`SensitiveDataProcessor::redact(array $data, array $extraSensitiveKeys = []): array`
  - 默认敏感键正则补齐个人敏感字段：`'/password|passwd|secret|token|authorization|cookie|api_key|private_key|email|phone|mobile|id_card|bank_card/i'`（兼容现有 `SensitiveDataProcessorTest` 全部断言并覆盖深层嵌套数组与大小写变体）；
  - 叠加注解 `$attr->redactFields`（按不区分大小写精确匹配键名掩码为 `'***'`）。
- **合法 JSON 截断算法（保证落库恒为可 `JSON.parse` 的合法 JSON 字符串或 `null`）**：
  - 常量 `MAX_PAYLOAD_BYTES = 8192`（**包含截断包装与 `_truncated` 标记在内的最终总字节上限**）：
    1. `$recordQuery === false` 或空数组 → 返回 `null`；`$recordBody === false` 或空数组 → 返回 `null`；
    2. 先执行 `SensitiveDataProcessor::redact($raw, $extraKeys)` 完成全量深层脱敏；
    3. 递归对所有超过 1024 字节的标量字符串值先用 `mb_strcut($val, 0, 1024, 'UTF-8') . '...[truncated]'` 收缩，再用 `json_encode($sanitized, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE)` 编码（天然防御 `?q=%FF` 等非法 UTF-8 字节）；
    4. 若 `strlen($encoded) <= 8192` → 直接返回完整合法 JSON；
    5. 若仍超出 `8192` 字节 → 构造合法 JSON 截断包装：
       `{"_truncated":true,"original_bytes":<N>,"preview":"<UTF-8 安全截断文本>"}`，动态预留包装开销与 JSON 转义余量，确保最终 `json_encode` 输出字节数严格 `<= 8192` 且 100% 为合法 JSON！
  - `user_agent` 统一经 `mb_strcut($ua, 0, 512, 'UTF-8')` 截断；API 详情中 `request_query` / `request_body` 类型固定为 `string | null`，前端详情页优先 `JSON.parse` 美化缩进展示，解析异常时回退 `<pre>` 纯文本展示。

### 3. `HttpOperationCompletedEvent` 契约、事务独立性与数据库表设计

- **`backend/app/common/event/HttpOperationCompletedEvent.php` 完整契约**：
  - 字段与类型（全显式私有属性 + 具名只读 getter，零 `readonly`）：
    - `userId: ?int`、`username: string`、`method: string`、`path: string`、`routeName: ?string`、`permissionCode: ?string`、`actionLabel: string`、`requestQuery: ?string`、`requestBody: ?string`、`httpStatus: int`、`responseCode: int`、`errorMessage: string`、`durationMs: int`、`clientIp: string`、`userAgent: string`、`requestId: ?string`、`createdAt: string`（`Asia/Shanghai` `Y-m-d H:i:s`）。
  - **采集时点与事务独立性条件**：
    - `OperationAuditMiddleware` 处于控制器外部，在 `$handler($request)` 返回 `Response` 后才采集状态、耗时与 `createdAt` 并派发 `HttpOperationCompletedEvent`；此时所有 Service 内的 `TransactionManager::run()` 已完成提交或回滚（`transactionLevel() === 0`），因此 `OperationLogListener` 执行的单行 `INSERT` 与主业务事务 100% 物理独立——即便主业务事务回滚（409/422/500），操作审计依然独立留痕！
    - 审计落库失败允许丢弃该条记录并记安全告警日志，避免同步审计阻塞或拖垮主业务。
- **Phinx 迁移与只追加审计表（统一 `created_at`）**：
  - `ops_login_log`：`id`, `user_id` (`NULL`, idx), `username` (idx), `action` (`login`/`logout`, idx), `status` (`1`/`0`, idx), `reason`, `client_ip`, `user_agent` (`VARCHAR(512)`), `request_id` (`NULL`, idx), `created_at` (`DATETIME`, idx)；
  - `ops_operation_log`：`id`, `user_id` (`NULL`, idx), `username` (idx), `method` (idx), `path`, `route_name`, `permission_code` (idx), `action_label`, `request_query` (`TEXT NULL`), `request_body` (`TEXT NULL`), `http_status` (idx), `response_code`, `error_message` (`VARCHAR(255)`), `duration_ms`, `client_ip`, `user_agent` (`VARCHAR(512)`), `request_id` (`NULL`, idx), `created_at` (`DATETIME`, idx)。

### 4. 全局可见口径、列表/详情字段隔离与时间筛选契约

- **数据范围口径**：`ops_login_log` 与 `ops_operation_log` 为全局安全审计数据，**不受 5 档部门 DataScope 裁剪**，由功能权限码严格控制（`ops:login-log:{list,view}`、`ops:operation-log:{list,view}`）。
- **列表与详情字段严格隔离（防仅持 `list` 绕过 `view`）**：
  - `LoginLogTable::LIST_COLUMNS`：`id`/`user_id`/`username`/`action`/`status`/`reason`/`client_ip`/`request_id`/`created_at`（不含 `user_agent`）；详情返回全列（含 `user_agent`）；
  - `OperationLogTable::LIST_COLUMNS`：`id`/`user_id`/`username`/`method`/`path`/`route_name`/`permission_code`/`action_label`/`http_status`/`response_code`/`duration_ms`/`client_ip`/`request_id`/`created_at`（**明确不含 `request_query`、`request_body`、`error_message`、`user_agent`**）；详情（需 `ops:operation-log:view`）返回完整列！
  - 列表与详情均通过 `UserApi::findByIds()` 批量补齐最新 `nickname`（零跨模块表访问、零 N+1）。
- **时间范围筛选契约（`start_time` / `end_time`）**：
  - 支持带时区偏移 ISO 8601（如 `2026-12-07T00:00:00+08:00` 或 `2026-12-07T00:00:00Z`，统一换算至 `Asia/Shanghai`）与 `Y-m-d H:i:s`（按 `Asia/Shanghai` 解释）；
  - 查询采用**闭区间语义**：`created_at >= start_time` 且 `created_at <= end_time`；格式非法或 `start_time > end_time` 返回 HTTP `422` 及字段级 `errors`。

### 5. `GET /api/v1/ops/server` 契约、超时预算与 Worker/整机指标口径

- **认证前提**：需经 `AuthMiddleware` + `PermissionMiddleware`（`ops:server:view`）。认证阶段依赖不可用由认证器 fail-closed 返回 HTTP `503`；外围无状态存活检查请走公开 `GET /api/v1/health`。
- **认证通过后的探活超时预算**：
  - 单一截止时间控制：单依赖探活硬预算 `<= 1000ms`，MySQL 与 Redis 串行总探活预算 `<= 2500ms`；
  - MySQL 探活：优先基于 `mysqli` 非阻塞异步查询（`MYSQLI_ASYNC` + `mysqli_poll` 按精确剩余微秒轮询）与 `SELECT /*+ MAX_EXECUTION_TIME(...) */ VERSION() AS version`，到达截止时间瞬间硬中断关闭连接；
  - Redis 探活：独立短超时 `PhpRedis` 客户端，在 `connect`/`auth`/`select`/`ping`/`info` 每一步执行前动态按单一截止时间收窄 `OPT_READ_TIMEOUT` 剩余秒数，到达截止时间硬中止；
  - 单个依赖超时或抛错仅将自身降级为 `{ status: 'error', latency_ms: null, version: null }`，不中断 HTTP `200` 响应且不泄露任何 DSN、密码或堆栈。
- **精确响应字段、单位与视角区分**：
  - `runtime`（**当前处理请求的 PHP/Workerman Worker 进程视角**，启动时间由 `ModuleBootstrap::start()` 记录于 `WorkerClock`，确保延迟首次访问亦准确反映 Worker 运行时长）：
    - `php_version: string`、`sapi: string`、`os: string`、`timezone: string`、`server_time: string`（ISO 8601 `+08:00`）
    - `worker_memory_bytes: int`（单位：字节）、`worker_peak_memory_bytes: int`（单位：字节）、`memory_limit: string`、`worker_uptime_seconds: int`（单位：秒）
  - `disk`（**项目根所在宿主机分区视角**，系统调用不可读时显式返回 `null`）：
    - `total_bytes: int|null`、`free_bytes: int|null`、`used_bytes: int|null`、`usage_percent: float|null`（0..100，保留 1 位小数）
  - `dependencies`：
    - `mysql`: `{ status: 'ok'|'error', latency_ms: int|null, version: string|null }`（`latency_ms` 单位：毫秒）
    - `redis`: `{ status: 'ok'|'error', latency_ms: int|null, version: string|null }`（`latency_ms` 单位：毫秒）

### 6. 前端 `ops` 模块设计（极简紧凑风格）

- `frontend/src/modules/ops/{types.ts,api/logs.ts,api/server.ts,components/LogDetailDialog.tsx,pages/LoginLogsPage.tsx,pages/OperationLogsPage.tsx,pages/ServerMonitorPage.tsx,routes.tsx,index.ts}`，在 `frontend/src/modules/index.ts` 注册 `opsModule`。
- 表格页无冗余卡片标题/技术副标题，统一 `flex flex-wrap items-center gap-2` 筛选栏 + `variant="secondary"` 「查询」 + `variant="outline"` 「重置」按钮 + 标准分页 + `AbortSignal` 防竞态；详情弹窗对 `request_query`/`request_body` 先 `JSON.parse` 美化格式化，解析失败安全回退纯文本 `<pre>` 展示；服务监控页显式区分「当前 Worker 进程指标」「宿主机磁盘空间」「核心依赖实时探活」。

## Risks / Trade-offs

- **[同步审计写入在数据库慢查询期间对请求尾延迟的影响]** → 单行只追加 `INSERT` 在正常 InnoDB 下耗时 < 5ms 且不参与主业务事务；若数据库抖动异常则隔离丢弃并落安全告警日志，绝不将 200 业务响应变成 500。未来如遇极高写 QPS，只需替换 `OperationLogListener` 内部投递至异步队列，外部契约与 `#[AuditLog]` 零改动。
- **[个人敏感字段 `email`/`phone` 默认全局掩码]** → 保护操作日志与 Monolog 日志不泄露个人 PII，符合 `openspec/config.yaml` 脱敏铁律；如未来某业务接口需审计非敏感字段，可正常记录在 `request_body` 其余字段中。

## Migration Plan

1. **数据库迁移**：执行 `php backend/webman db:migrate` 创建 `ops_login_log` 与 `ops_operation_log` 表。
2. **自动同步菜单**：执行 `php backend/webman system:sync-menus`（或在菜单管理页点击「一键同步菜单」）自动写入 `ops` 目录、3 个页面菜单与 5 个权限按钮。
3. **验证上线**：重载/重启 Webman Worker，验证认证事件写入 `ops_login_log`、真实 `App::getCallback()` 链路下 `#[AuditLog]` 写操作与异常响应写入 `ops_operation_log`、服务监控页正常返回脱敏指标。
4. **完整回滚策略**：
   - 切回代码并重载/重启 Webman Worker；
   - 停用或清理已同步的 `ops` 菜单与角色权限关联（应急最小回滚：将 `sys_menu` 中 `code = 'ops'` 目录置 `status = 0` 使整棵 `ops` 导航子树立即隐藏；彻底回滚：先删除 `sys_role_menu` 中指向 `sys_menu.code LIKE 'ops%'` 的关联行，再删除对应 `sys_menu` 行）；
   - 执行 `UPDATE sys_rbac_meta SET rbac_version = rbac_version + 1, updated_at = NOW() WHERE id = 1` 刷新全站在线会话权限与侧边栏导航缓存，确保不残留失效 `/ops/*` 入口；
   - 仅在显式备份确认后执行 `php backend/webman db:rollback -t 20261206000002` 回滚审计表迁移。
