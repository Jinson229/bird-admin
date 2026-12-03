# Proposal

## Why

当前 `bird-admin` 仓库仅包含初始化的 Webman 2.1 后端模板（含 PHP 8.3 容器镜像、默认 Eloquent 示例与自动路由）以及空目录 `frontend/`，尚未建立模块化运行基座、统一 HTTP/分页/鉴权契约、无 ORM 数据访问层、前端管理后台壳层与双端自动化质量门禁。在进入任何业务模块开发之前，必须先完成前后端基础设施、运行环境与机器门禁初始化，将项目架构约束转化为可运行、可测试、可由 CI 强制拦截的工程基座。

## What Changes

- **后端模块化运行与事件基座（`backend/app/common/`）**：
  - 建立 `ModuleRegistry` 与 `ModuleBootstrap`，在 Worker 启动期加载并校验所有 `app/module/*/module.php`（重复模块名、重复路由、重复权限码、跨层/同层非法依赖、DAG 环检测、监听器类与方法有效性）。
  - 建立轻量同步 `EventBus` 与统一事务管理器 `TransactionManager`，支持启动期只读装配、Webman DI 无状态监听器解析、同连接事务参与与异常回滚传播、递归深度保护，以及按请求/连接/事务层级隔离的提交后（after-commit）外部副作用钩子（含混合嵌套、局部回滚与失败隔离补偿语义）。
- **后端 HTTP 契约、路由安全、跨域与可观测性（`backend/app/common/` & `backend/config/`）**：
  - **BREAKING**：在 `backend/config/route.php` 启用 `Route::disableDefaultRoute()`，全面关闭 Webman 默认自动路由，移除模板默认路由与 Eloquent 示例文件（移入唯一隔离目录）。
  - 建立统一 JSON 响应器（`{ code, msg, data }`，422 附字段级 `errors`）、统一异常处理器（显式适配框架 `PageNotFoundException`/`InputTypeException` 等异常并返回真实 HTTP 404/405/422，生产关闭堆栈泄露）、响应头 `X-Request-Id` 中间件、可选跨域 `CorsMiddleware`（显式暴露 `X-Request-Id`）、序列化规范（ISO 8601 `Asia/Shanghai`、超安全整数 ID 转字符串、显式 `null`）、以及 Monolog 敏感字段日志脱敏处理器。
  - 建立默认拒绝的认证与权限中间件契约（401/403、公开路由显式白名单、请求级 `AuthContext`、`DataScopeGuard`），并提供显式公开的健康检查探针 `GET /api/v1/health`。
  - 改造 `backend/config/{app,database,redis}.php` 从 `.env` 读取敏感配置并提供 `.env.example`；同步升级 `backend/Dockerfile` 至 PHP 8.5 与必要扩展。
- **后端无 ORM 数据访问与迁移基座（`backend/app/common/database/` & `backend/phinx.php`）**：
  - 建立静态无状态 `BaseTable`（全项目唯一允许调用 `support\Db::table()` 的薄基类），所有写操作强制经受控写方法（含 `updateWhere`）执行可写字段白名单过滤并由静态分析与架构测试禁止通过原始 Builder 绕过写入；内置全新只读 `Query\Builder` 创建、排序字段白名单 + 主键次级稳定排序、强制分页上限 `100` 与 `422` 校验兜底。
  - 建立基于 `webman/validation` 的 `BaseValidator` 与 `PaginationValidator`，统一抛出 HTTP `422` 与字段级错误明细。
  - 接入 Phinx 数据库迁移配置与迁移目录结构，并建立隔离测试表的真实 MySQL 集成测试套件。
- **前端模块化管理后台基座与联调方案（`frontend/`）**：
  - 使用 pnpm 初始化 React + TypeScript（strict）+ Rsbuild 2.x（含开发环境 `/api` 同源代理与 `PUBLIC_API_BASE_URL` 配置）+ Tailwind CSS（语义化明暗 Token）+ shadcn/ui 原语层（`src/components/ui/`）。
  - 建立 `src/common/` 共享基座：统一 HTTP Client（Token 注入、`X-Request-Id` 透传与读取、401 处理、`AbortController` 竞态取消、统一错误解析）、权限码守卫（路由与按钮级）、防重复提交 Hook、前端 `ModuleRegistry` 与后台布局壳层（动态挂载模块路由/菜单，内置加载/空/错/无权基础状态视图）。
- **双端质量工具链、架构门禁与 CI 闭环**：
  - 后端升级 PHP 要求至 `>=8.5`，接入 PHP-CS-Fixer（`cs-fix`/`cs-check`，禁引入 `readonly`）、PHPStan（level 7+，含自定义规则禁 `readonly` 与原始 Builder 写入）、Pest 及 AST 级 Architecture Tests（基于真实符号解析拦截跨模块 FQCN 绕过与全部后端铁律）以及真实 MySQL 集成测试（`composer test:integration`）。
  - 前端接入 `tsc --noEmit`（`typecheck`）、ESLint（含 `no-explicit-any`、`eslint-plugin-boundaries` 含 `src/modules/index.ts` 装配入口分类与 `no-cycle` 防环）、Vitest（`test`）及 Rsbuild（`build`）。
  - 新增 GitHub Actions CI 工作流，锁定 OpenSpec CLI 版本与锁文件检查，接入 MySQL 8 服务容器、容器镜像构建验证、共享契约联动触发策略以及稳定的 `ci-gate` 总聚合阻断检查。

## Capabilities

### New Capabilities
- `backend/module-runtime`: 后端模块清单加载、启动期完整性与 DAG 依赖校验、AST 级跨模块引用边界以及同步 `EventBus` 与多层级隔离事务提交后副作用语义。
- `backend/http-contract`: 后端显式路由与禁用默认路由、默认拒绝的认证/授权中间件机制、统一 `{ code, msg, data }` 响应与含框架 404/405 适配的异常处理、`X-Request-Id` 响应头、可选 CORS、序列化规范、敏感日志脱敏与健康探针。
- `backend/data-access`: 后端静态无状态 `BaseTable` Query Builder 基座、不可绕过的可写/排序白名单、强制分页 1..100 与 422 校验、稳定排序、独立校验器适配、Phinx 迁移与真实 MySQL 集成验证。
- `frontend/admin-shell`: 前端模块化管理后台基座，含模块注册与动态路由/菜单壳层、开发环境 `/api` 代理与联调策略、shadcn/ui 原语与 Tailwind Token 体系、统一 HTTP Client（竞态取消/401/信封解包）、权限守卫与防重提交能力。
- `quality/ci-gates`: 后端（`cs-fix`/`cs-check`/`analyse`/`test`/`test:integration`、AST 架构测试与 PHP 8.5 容器镜像一致性）、前端（`typecheck`/`lint` 含装配入口边界防环/`test`/`build`）、锁定版本 OpenSpec 严格校验及带稳定 `ci-gate` 聚合检查的 CI 流水线。

### Modified Capabilities
<!-- 当前仓库为新建项目，尚无已有主 specs 需要修改。 -->

## Impact

- **后端模块与基座边界**：仅新增 `backend/app/common/`（Layer 0 基座）及 `backend/config/`、`backend/tests/`、`backend/database/migrations/`，升级 `backend/Dockerfile` 至 PHP 8.5，不新增业务模块（`app/module/*` 留空目录及测试夹具，不引入模块间 `requires`、业务 `api/` 门面或业务事件）；清理默认残留 `backend/app/model/Test.php` 与根级空 `package-lock.json`（均按安全规则移入唯一隔离目录）。
- **前端模块与基座边界**：新建 `frontend/src/common/`、`frontend/src/components/ui/`、`frontend/src/app/` 及空 `frontend/src/modules/index.ts` 装配入口，配置 Rsbuild 开发 `/api` 同源代理，不引入业务模块页面。
- **公共契约与安全影响**：
  - 确立全项目统一响应信封 `{ code, msg, data }`、422 `errors` 明细、真实 HTTP 404/405 映射、响应头 `X-Request-Id`（含跨域暴露头）与分页契约 `{ items, total, page, page_size }`。
  - 确立全局禁用 Webman 默认路由与默认拒绝鉴权基线，权限码格式 `<module>:<resource>:<action>`。
  - 建立 Phinx 迁移工具配置与真实 MySQL 隔离测试表验证能力（本次不新建生产业务表）。
- **依赖与 CI**：
  - `backend/composer.json` 要求 `php >= 8.5`，新增运行依赖（`vlucas/phpdotenv`、`robmorgan/phinx`）与开发依赖（`friendsofphp/php-cs-fixer`、`phpstan/phpstan`、`pestphp/pest`、`nikic/php-parser`）。
  - `frontend/package.json` 新增 React、Rsbuild 2.x、Tailwind CSS、shadcn/ui 依赖、React Router、TanStack Query、Zod、React Hook Form、ESLint 边界与防环插件、Vitest 等依赖。
  - 新增 `.github/workflows/ci.yml`（含 MySQL 8 服务、`@fission-ai/openspec@2.3.0`、锁文件校验、Docker 构建校验与 `ci-gate` 总状态）与根级 `.gitignore`。
