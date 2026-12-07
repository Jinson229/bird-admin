# Tasks

## 1. 共享基座原生 #[AuditLog] 注解、个人敏感字段脱敏与真实 Webman 非阻断审计中间件

- [x] 1.1 扩展 `backend/app/common/log/SensitiveDataProcessor.php` 公开静态递归脱敏方法 `redact(array $data, array $extraSensitiveKeys = []): array` 并补齐个人敏感字段（`email`/`phone`/`mobile`/`id_card`/`bank_card`）默认掩码；新增 `backend/app/common/audit/AuditLog.php` 原生注解（方法级/类级，`action`/`enabled`/`recordQuery`/`recordBody`/`redactFields`）与 `backend/app/common/event/HttpOperationCompletedEvent.php`（完整强类型契约）；扩展 `ModuleRegistry` 在 `registerRoutes()` 启动期预解析路由回调上的 `#[AuditLog]` 并暴露 `auditLogFor()` 只读查表，补充单元测试覆盖优先级、嵌套个人敏感字段脱敏及 `SensitiveDataProcessorTest` 回归通过。
- [x] 1.2 实现 `backend/app/common/http/middleware/OperationAuditMiddleware.php` 并在 `backend/config/middleware.php` 挂载于 `AuthMiddleware` 与 `PermissionMiddleware` 之间：对齐真实 Webman `App::getCallback()` 通过 `Response` 与原生 `Response::exception()` 提取 200/403/404/405/409/422/500 状态与脱敏错误摘要（同时兼容直接抛异常测试管道）、实现 <= 8192 字节（含 `_truncated` 包装）合法 JSON 截断与 `user_agent` <= 512 字节截断、全程 `try/catch` 隔离参数清洗（含 `?q=%FF` 非法 UTF-8）、编码、派发与错误日志自身异常、跳过未匹配路由与 `recordQuery: false`/`recordBody: false`；为 `system` 模块控制器写方法补齐中文 `#[AuditLog]` 注解（含 `login`/`logout` 豁免、改密/重置密码 `recordBody: false`），编写单元测试与基于真实 `Webman\App::getCallback()` 的 Feature 测试验证通过。

## 2. 后端 `ops` 运维核心模块（迁移、审计日志、分块清理与限时服务探活）

- [x] 2.1 创建 Phinx 迁移 `backend/database/migrations/*_create_ops_audit_log_tables.php`（建立 `ops_login_log` 与 `ops_operation_log`，时间列统一为 `created_at` 及查询/清理索引，无 `deleted_at`），验证 `php backend/webman db:migrate -e testing --dry-run`、迁移与回滚通过。
- [x] 2.2 在 `backend/app/module/ops/` 新增无状态表类 `table/{LoginLogTable,OperationLogTable}.php`（严格区分列表摘要列 `LIST_COLUMNS` 与详情全列，并提供分块清理方法 `countOlderThan`/`deleteOlderThanInChunks`）、校验器 `validator/{LoginLogListValidator,OperationLogListValidator}.php`（分页 `1..100`、ISO 8601/`Y-m-d H:i:s` 换算 `Asia/Shanghai` 闭区间 `start_time <= end_time` 422 校验）及监听器 `listener/{LoginLogListener,OperationLogListener}.php`（独立于业务事务、落库失败允许丢弃并仅落白名单安全告警日志），编写单元测试验证列表/详情列隔离、时间边界 422 与落库异常隔离通过。
- [x] 2.3 实现 `service/{LoginLogService,OperationLogService,ServerMonitorService}.php`（日志全局可见不按部门裁剪、列表严禁返回 `request_query`/`request_body`/`error_message`/`user_agent`、经 `UserApi::findByIds()` 批量补齐昵称防 N+1；服务监控区分当前 Worker 指标与宿主机磁盘指标、单次 MySQL/Redis 探活限时 <= 1000ms 并异常隔离降级返回 `status: "error"` 与零凭据泄露）、`controller/{LoginLogController,OperationLogController,ServerMonitorController}.php`、`command/PruneLogsCommand.php`（`php webman ops:prune-logs --days --chunk --dry-run --type`），并在 `ops/module.php` 与 `ops/routes.php` 声明 `layer => 'core'`、`requires => ['system']`、5 个权限码、4 个事件监听器、1 条命令、9 个自动同步菜单及 5 条显式路由；编写单元、命令与基于真实 `App::getCallback()` 的 Feature 测试覆盖 401/403/404/405/422/500、认证前 503 vs 认证后探针降级 200、列表/详情权限隔离与 `php webman list` 发现并验证全量 Pest 与 AST 架构测试通过。

## 3. 前端 `ops` 运维模块页面与交互测试

- [x] 3.1 在 `frontend/src/modules/ops/` 新增 `types.ts`、`api/{logs,server}.ts`、`components/LogDetailDialog.tsx`、`pages/{LoginLogsPage,OperationLogsPage,ServerMonitorPage}.tsx`、`routes.tsx`、`index.ts`，并在 `frontend/src/modules/index.ts` 注册 `opsModule`：延续极简无多余卡片标题与统一「查询」/「重置」工具栏风格、支持时间段/状态/链路 ID 筛选与标准分页、`LogDetailDialog` 支持合法 JSON 美化展示及非 JSON 纯文本回退、`ServerMonitorPage` 清晰区分 Worker 指标与宿主机磁盘指标（兼容 `null` 与 `error` 降级态）；同步扩展前后端路由权限一致性测试覆盖 `ops` 3 页面并编写 `frontend/tests/ops-module-pages.test.tsx` 覆盖加载/空/错/无权态、权限显隐、JSON 回退与筛选竞态取消，验证 `pnpm typecheck`/`lint`/`test`/`build` 通过。

## 4. 真实 MySQL + Redis 集成验证与全量质量门禁

- [x] 4.1 新增真实 MySQL + Redis 集成测试 `backend/tests/Integration/OpsAuditAndMonitorIntegrationTest.php`，实测 `db:migrate`、登录成功/失败/登出事件真实落库 `ops_login_log`、真实 `App::getCallback()` 链路下 `#[AuditLog]` 写操作与 403/422/500 响应及个人敏感字段/超长 JSON 截断真实落库 `ops_operation_log`（含主业务事务回滚后审计独立留痕）、经 `UserApi::findByIds()` 跨模块查询、`ops:prune-logs --dry-run` 与分块清理、以及 `GET /api/v1/ops/server` 真实 MySQL + Redis 延迟探活与认证后探针降级，执行 `TEST_DB_ENABLED=1 TEST_REDIS_ENABLED=1 composer test:integration` 通过。
- [x] 4.2 运行全量范围匹配门禁：`openspec validate ops-audit-monitoring --strict`、后端 `composer validate --strict` / `composer cs-check` / `composer analyse` / `composer test`、前端 `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build`，全部通过且确认无调试残留。
