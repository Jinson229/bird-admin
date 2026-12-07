# Proposal

## Why

当前 `bird-admin` 已完整落地 `system` 核心模块（认证会话、管理员、部门树、动态菜单与角色/5 档数据权限），并预埋了 3 个非阻断认证领域事件与 `UserApi` 批量门面，但系统仍缺乏登录安全审计、全站写操作留痕、过期日志分块清理以及服务运行态探活等基础运维可观测能力。作为第三阶段（Change 3），本变更引入全新 `ops` 运维管理核心模块，并在共享基座中以 PHP 8.5 原生 `#[AuditLog]` 注解驱动非阻断操作审计，打通项目首个跨模块单向协作闭环（`ops -> system` 与 `ops -> common`）。

## What Changes

- **共享基座原生审计注解与非阻断写操作中间件（`backend/app/common/`）**：
  - 扩展 `SensitiveDataProcessor::redact(array $data, array $extraSensitiveKeys = []): array` 供日志处理器与操作审计共用，将默认敏感键规则补齐个人敏感字段（`email`、`phone`、`mobile`、`id_card`、`bank_card`），统一先递归脱敏再序列化并保证落库内容恒为 <= 8192 字节（含截断包装）的合法 JSON 字符串或 `null`。
  - 新增 PHP 8.5 原生注解 `backend/app/common/audit/AuditLog.php`（`#[Attribute(Attribute::TARGET_METHOD | Attribute::TARGET_CLASS)]`，支持 `action`、`enabled`、`recordQuery`、`recordBody`、`redactFields`），严格遵循优先级 `方法级 #[AuditLog] > 类级 #[AuditLog] > 默认策略（仅已认证写操作 POST/PUT/PATCH/DELETE 兜底记录，GET 默认不记）`。
  - 扩展 `ModuleRegistry` 在启动期 `registerRoutes()` 一次性预解析全部路由回调上的 `#[AuditLog]` 冻结为只读元数据，供请求热路径 $O(1)$ 查表（零重复反射）。
  - 新增全局事件 `backend/app/common/event/HttpOperationCompletedEvent.php` 与中间件 `backend/app/common/http/middleware/OperationAuditMiddleware.php`（挂载于 `AuthMiddleware` 与 `PermissionMiddleware` 之间）：对齐真实 Webman `App::getCallback()` 执行链，以实际 `Response` 状态/信封及原生 `Response::exception()` 为主解析业务码与脱敏错误（兼容直接抛异常调用）；全程隔离参数清洗（含非法 UTF-8 如 `?q=%FF`）、脱敏、JSON 编码、事件派发及错误日志自身的任何异常，绝不覆盖原业务响应或业务异常。
  - 为 `system` 模块现有控制器补充清晰中文 `#[AuditLog]` 注解（含 `AuthController::{login,logout}` 标 `enabled: false`、`changePassword` 与 `UserController::resetPassword` 标 `recordBody: false`）。
- **`ops` 运维核心模块后端（`backend/app/module/ops/` & `backend/database/migrations/`）**：
  - 新增 Phinx 迁移创建只追加审计表 `ops_login_log` 与 `ops_operation_log`（时间列全库统一为 `created_at` 并建索引，无 `deleted_at`）。
  - 新增 `ops/module.php`（`layer => 'core'`、`requires => ['system']`），显式声明 5 个权限码（`ops:login-log:{list,view}`、`ops:operation-log:{list,view}`、`ops:server:view`）、4 个无状态事件监听器（订阅 `system` 3 个认证事件与 `common` 的 `HttpOperationCompletedEvent`）、1 条分块清理命令（`php webman ops:prune-logs`）及完整 `ops` 目录/3 页面/5 按钮 `menus` 清单。
  - 新增登录日志与操作日志只读分页筛选与详情接口：明确为**全局审计可见（不受部门 DataScope 裁剪）**，严格隔离列表摘要与详情载荷（列表不返回 `request_query`/`request_body`/`error_message`/`user_agent`，防止仅持 `list` 绕过 `view` 权限），支持 `Asia/Shanghai` 闭区间 `start_time`/`end_time` 422 校验、标准分页 `1..100` 422 校验及经 `UserApi::findByIds()` 批量补齐操作人昵称（零 N+1）。
  - 新增只读服务运行监控接口 `GET /api/v1/ops/server`：明确区分「认证前依赖不可用（fail-closed 返回 HTTP 503）」与「认证授权通过后探针失败（降级返回 `status: "error"` 且接口返回 HTTP 200）」，明确区分当前 Worker 进程指标与宿主机磁盘指标、字段名/单位/`null` 语义及单次探活超时预算（MySQL/Redis 各 <= 1000ms，总探活预算 <= 2500ms）。
  - 新增分块日志清理命令 `php webman ops:prune-logs --days=90 [--chunk=1000] [--dry-run] [--type=all|login|operation]`。
- **`ops` 运维模块前端（`frontend/src/modules/ops/` & `frontend/src/modules/index.ts`）**：
  - 新增 `LoginLogsPage`（`/ops/login-logs`）、`OperationLogsPage`（`/ops/operation-logs`）、`ServerMonitorPage`（`/ops/server`）与只读 `LogDetailDialog`（合法 JSON 格式化展示并带解析失败纯文本回退），沿用统一极简紧凑筛选栏（无多余卡片标题/技术副标题、统一「查询」/「重置」按钮）、标准分页、`AbortSignal` 防竞态、权限码守卫与状态视图，并在 `frontend/src/modules/index.ts` 注册 `opsModule`。

## Capabilities

### New Capabilities
- `ops/audit-logs`: 运维审计日志管理，覆盖 `ops_login_log`/`ops_operation_log`（统一 `created_at`）、基于事件订阅的非阻断落库与容错策略、全局可见口径与列表/详情字段隔离、跨模块 `UserApi::findByIds()` 防 N+1、闭区间时间段与分页 422 校验、分块清理 CLI `ops:prune-logs` 及前端登录/操作日志只读页面。
- `ops/server-monitor`: 服务运行态监控概览，覆盖只读 `GET /api/v1/ops/server`（区分认证前 fail-closed 与认证后探针限时降级、当前 Worker 指标与宿主机磁盘指标单位与 `null` 语义、零凭证泄露）及前端服务监控页面。

### Modified Capabilities
- `backend/http-contract`: 扩展共享 HTTP 层提供 PHP 8.5 原生 `#[AuditLog]` 注解、启动期预解析、含个人敏感字段的 `SensitiveDataProcessor::redact()`、<= 8192 字节合法 JSON 截断契约，以及适配真实 Webman `App::getCallback()` 与 `Response::exception()` 的全程非阻断 `OperationAuditMiddleware` 与 `HttpOperationCompletedEvent`。

## Impact

- **后端模块与基座边界**：
  - **修改 `common/` 基座**：新增 `audit/AuditLog.php`、`event/HttpOperationCompletedEvent.php`、`http/middleware/OperationAuditMiddleware.php`，扩展 `log/SensitiveDataProcessor.php`（公开 `redact()` 并补齐个人敏感字段掩码）与 `module/ModuleRegistry.php`（启动期预解析路由 `#[AuditLog]` 元数据）；更新 `config/middleware.php` 注册 `OperationAuditMiddleware`。保持 `common -> module` 零反向依赖。
  - **新增核心模块 `ops`**：`backend/app/module/ops/`（`layer => 'core'`、`requires => ['system']`），单向消费 `system/event/*` 与 `system/api/UserApi`，零反向依赖、零跨模块表访问。
  - **轻微注解补充 `system`**：仅为 `system` 控制器写操作方法添加 PHP 原生 `#[AuditLog]` 注解，不改变既有业务逻辑与接口契约。
- **前端模块与基座边界**：
  - **新增前端模块 `ops`**：`frontend/src/modules/ops/{types.ts,api/,components/,pages/,routes.tsx,index.ts}`，仅在 `frontend/src/modules/index.ts` 注册导出，零修改 `src/common/` 与 `src/components/ui/`，严守 ESLint 6 类边界。
- **数据库迁移、权限码与路由鉴权变更**：
  - **数据库迁移**：新增创建 `ops_login_log` 与 `ops_operation_log` 表的 Phinx 迁移。
  - **新增权限码（5 个）**：`ops:login-log:list`、`ops:login-log:view`、`ops:operation-log:list`、`ops:operation-log:view`、`ops:server:view`。
  - **新增路由（5 条）**：`GET /api/v1/ops/login-logs`、`GET /api/v1/ops/login-logs/{id:[1-9]\d*}`、`GET /api/v1/ops/operation-logs`、`GET /api/v1/ops/operation-logs/{id:[1-9]\d*}`、`GET /api/v1/ops/server`。
- **验收门禁**：跨模块与跨端变更，须通过 `openspec validate ops-audit-monitoring --strict`、后端 `composer cs-check`/`analyse`/`test`（含真实 `App::getCallback()` 链路与 AST 跨模块边界测试）/`test:integration`（真实 MySQL + Redis）及前端 `pnpm typecheck`/`lint`/`test`/`build`。
