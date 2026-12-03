# Design

## Context

参见 `proposal.md` 中的动机与范围。当前仓库实测状态如下：
- **运行环境**：本机已安装 PHP `8.5.13`（启用 `PDO`、`pdo_mysql`、`mysqli`、`redis`、`pcntl`、`posix`、`mbstring`、`json`，**未安装 `pdo_sqlite`**）、Composer `2.11.2`、Node `v22.23.5`、pnpm `12.18.0`、OpenSpec CLI `2.3.0`。
- **后端现状（`backend/`）**：Webman `2.1` 初始脚手架，已安装 `webman/database`（基于 `Webman\Context` 与连接池）、`webman/redis`、`webman/validation`、`webman/console`、`illuminate/pagination`。
  - 关键实测差异 1：`vendor/webman/validation/src/Validator.php` 的默认 `validate()` 失败时抛 code `400` 且仅保留首条消息，不满足 HTTP `422` 与字段级 `errors` 契约。
  - 关键实测差异 2：`vendor/workerman/webman-framework/src/support/exception/PageNotFoundException.php` 在 `$request->expectsJson()` 时返回 **HTTP 200**，否则返回 HTML；`App.php` 对未匹配路径调用 `Route::fallback` 或抛 `PageNotFoundException`（405 同理）。
  - 关键实测差异 3：`backend/Dockerfile` 当前停留在 `php:8.3.22-cli-alpine` 且第 14 行 `RUN` 命令缺少 `&&`、未安装 `redis` 等扩展。
  - 启动顺序实测：`support/bootstrap.php` 先执行 `config/bootstrap.php` 中全部 Bootstrap 类，随后调用 `Route::load()` 加载 `config/route.php`。
  - 现有默认文件：`app/process/Monitor.php` 含 `echo`、定时器闭包与函数内 `static` 变量；`app/model/Test.php` 为自带 Eloquent 示例；`config/app.php` 已开启 `'controller_reuse' => false` 与 `'default_timezone' => 'Asia/Shanghai'`。
- **前端现状（`frontend/`）**：空目录；仓库根目录残留空 `package-lock.json`。

## Goals / Non-Goals

**Goals:**
- 建立后端 Layer 0 基座（`backend/app/common/`），完成模块注册与 DAG 校验、同步事件与三维隔离事务提交后回调、不可绕过白名单的静态无状态 `BaseTable`、422 校验适配、含框架 404/405 映射的统一 HTTP 契约、默认拒绝鉴权钩子与可选 CORS。
- 升级 `backend/Dockerfile` 至 PHP 8.5 运行环境并验证容器启动。
- 建立前端基座（`frontend/src/common/`、`src/components/ui/`、`src/app/`、`src/modules/index.ts`），完成 Rsbuild 2.x + `/api` 开发同源代理 + Tailwind 语义 Token + shadcn/ui、模块注册壳层、统一 HTTP Client、权限守卫、竞态/防重保护与状态视图。
- 落地闭合的双端自动化机器门禁（PHP-CS-Fixer、PHPStan 自定义规则、Pest + `nikic/php-parser` AST 架构测试、真实 MySQL 集成测试、Phinx、tsc、ESLint 边界/防环、Vitest、Rsbuild、锁定版本 OpenSpec 校验、GitHub Actions CI + 稳定 `ci-gate` 聚合检查）。

**Non-Goals:**
- 不实现具体业务模块（如登录颁证、用户/角色/菜单 CRUD、操作审计落库）；认证与权限中间件本阶段仅定义接口契约与默认拒绝基线。
- 不引入 Eloquent ORM、Repository 中间层或强制 DTO 类体系。
- 不改造 Webman 框架自带的 `app/process/Monitor.php`。
- 不新增生产业务表（真实 MySQL 集成测试仅使用测试期创建并清理的隔离专用表）。

## Decisions

### 1. 后端模块加载与启动期完整性校验（`ModuleRegistry` + `ModuleBootstrap`）
- **决策**：利用 Webman 原生启动时序拆分两步初始化：
  1. `config/bootstrap.php` 注册 `app\common\module\ModuleBootstrap`，在 Worker 启动期按顺序完成：`.env` 加载（`vlucas/phpdotenv`）-> 扫描 `app/module/*/module.php` -> 经 `ModuleRegistry` 执行完整校验与 Kahn 拓扑排序 -> 将已校验监听器只读装配到 `EventBus` -> 将 `ModuleRegistry` 与 `EventBus` 作为只读单例注册到 `support\Container`。
  2. `config/route.php` 首先调用 `Route::disableDefaultRoute()`，注册基座显式公开健康探针 `GET /api/v1/health` 与统一 JSON 兜底 `Route::fallback(...)`（返回真实 HTTP 404/405），再调用 `ModuleRegistry::registerRoutes()` 按拓扑顺序加载各模块 `routes.php` 并校验重复 `METHOD + normalizedPath` 冲突。
- **模块清单 Schema（`app/module/<mod>/module.php`）**：纯 PHP 数组，必含 `name`、`layer`（`core` | `business`）、`requires`（`list<string>`）、`routes`（路径或 `null`）、`permissions`（匹配 `^[a-z0-9_-]+:[a-z0-9_-]+:[a-z0-9_-]+$`）、`listeners`（`array<class-string, list<array{0: class-string, 1: string}>>`）。
- **分层与同层规则**：`common` 禁依赖任何模块；`core` 同层允许单向无环；`business` 默认禁依赖同层（仅允许经 `design.md` 评审后显式登记的只读/单向豁免且满足 DAG 无环）。启动期校验重复模块名、重复路由、重复权限码、非法跨层/同层/循环/缺失依赖、无效监听器类/方法，任一失败即 fail-fast。

### 2. 同步 `EventBus` 与三维隔离事务提交后回调（`TransactionManager` + `RequestTransactionManager`）
- **决策（事务边界闭合）**：
  - **统一业务事务入口**：业务模块（`app/module/`）所有事务 MUST 统一经 `app\common\database\TransactionManager::run(callable $callback, ?string $connection = null, int $attempts = 1)` 开启（Pest Arch Test 禁止 `app/module/` 直接调用 `Db::transaction()`、`beginTransaction()`、`commit()`、`rollBack()`）。
  - **兼容混合嵌套的底层挂钩**：实测 `webman/database` 将每请求连接池连接存于 `Webman\Context`，且底层 `Illuminate\Database\Connection` 在 `beginTransaction()`/`commit()`/`rollBack()`/`transaction()` 中均回调 `$connection->transactionsManager`（`begin`/`commit`/`rollback` 精确携带连接名与 `$level`）。
  - 因此实现 `app\common\database\RequestTransactionManager extends Illuminate\Database\DatabaseTransactionsManager`（内部按连接名 + 事务层级保存回调帧，**不存任何跨请求静态可变状态**），存入当前请求的 `Webman\Context` 并在获取连接时绑定到 `$connection->setTransactionManager($manager)`，同时通过 `Webman\Context::onDestroy()` 解绑连接上的 manager 并丢弃残留帧：
    - **三维隔离**：请求级（`Webman\Context`）× 连接名（`$connection->getName()`）× 事务层级（`$connection->transactionLevel()`）。连续请求间零泄漏；同一请求操作双连接互不干扰。
    - **混合嵌套真实提交识别**：无论外层是 `Db::transaction()` 还是 `TransactionManager::run()`，底层 `Connection` 仅在 `$newTransactionLevel === 0` 时通知 `RequestTransactionManager` 执行该连接累计的已提交帧；内层提交只把帧暂存给外层，绝不提前触发。
    - **内层局部回滚语义**：内层抛出异常回滚到 savepoint（`$newTransactionLevel > 0`）并被外层捕获时，`rollback($connName, $newTransactionLevel)` 精确丢弃所有 `level > $newTransactionLevel` 及其子事务帧，保留外层帧并在外层最终提交后执行。
    - **无活跃事务调用**：若调用 `TransactionManager::afterCommit($hook)` 时 `$connection->transactionLevel() === 0`，直接经同一失败隔离执行器立即执行。
  - **提交后回调失败与补偿策略**：
    - 数据库提交后，`RequestTransactionManager` 按 FIFO 依次执行每个回调，单回调及失败处理器 `AfterCommitFailureHandlerInterface::handle(...)` 均包裹在独立 `try/catch` 内：**回调自身或补偿处理器失败均不伪造数据库回滚，不向已提交调用方泄漏异常，不阻断后续独立回调**。
    - 支持每回调可选轻量重试（默认 `0` 次，避免阻塞 Workerman 请求线程；仅对显式声明幂等的回调允许小次数重试）。
    - 终态失败时记录含 `X-Request-Id`、连接名、回调名与脱敏异常的结构化错误日志，并调用容器注册的 `AfterCommitFailureHandlerInterface::handle(...)`（默认实现为结构化告警日志，业务可替换为死信表/告警/重投队列）；强一致投递场景（如支付通知、必须送达的邮件）规范约定在主事务内写入 Outbox 表或可靠队列，而非依赖进程内尽力而为回调。
- **同步 `EventBus`**：
  - 持有启动期只读装配映射；派发时按模块拓扑序 + 声明序经 `support\Container::get($class)` 解析无状态监听器实例调用 `$listener->$method($event)`；复用当前连接参与外层事务，异常向上传播触发回滚。
  - 递归深度保护采用兼容 Fiber 的栈计数（按 `Fiber::getCurrent()` 或 `'root'` 隔离并在 `try/finally` 递减），默认最大深度 `8`，超限抛 `EventRecursionException`。

### 3. 不可绕过的静态无状态 `BaseTable` 与 `BaseValidator`
- **决策**：
  - 坚持 `Controller -> Service -> XxxTable` 务实三层，不引入 Repository 与强制 DTO；数据流以关联数组、显式标量参数及 PHPStan array-shape 为主。
  - `BaseTable` 是全项目唯一允许调用 `support\Db::connection(...)->table(...)` 的类；严禁声明任何 `static` 属性；子类用 PHP 8.5 类型常量声明 `CONNECTION`、`TABLE`、`PK`、`DEFAULT_COLUMNS`、`WRITABLE_COLUMNS`、`SORTABLE_COLUMNS`。
  - **杜绝可写白名单与 `SELECT *` 绕过**：
    - `query(?array $columns = null)` / `queryAs(string $alias, ?array $columns = null)` 语义限定为**只读查询构建器**（每次返回全新 `Builder` 且默认强制 `select(DEFAULT_COLUMNS)`，拒绝 `SELECT *` 与 `table.*`）。
    - 所有数据库写操作 MUST 经 `BaseTable` 受控写方法执行：`insert(array $data)`、`insertGetId(array $data)`、`updateById(int|string $id, array $data)`、`updateWhere(array $conditions, array $data)`、`deleteById(int|string $id)`、`deleteWhere(array $conditions)`。
    - 所有插入与更新方法（**包含 `updateWhere()`**）均强制调用 `filterWritable($data)` 过滤非白名单列（过滤后为空抛出 HTTP `422` `ValidationException`）；`updateWhere()` 与 `deleteWhere()` 强制校验 `$conditions` 非空防全表误写/误删。
    - 通过共享策略清单 `PHPStanRules\DatabaseGuardPolicy`（覆盖全部 16 个 `Query\Builder` 写方法，含 `incrementEach`/`decrementEach`/`insertOrIgnoreUsing`/`insertOrIgnoreReturning`/`updateFrom` 并由反射测试防漂移）驱动 PHPStan `ForbidRawBuilderWriteRule`、`ForbidDirectDbConnectionBypassRule` 与 Pest AST 架构测试（含局部变量与参数来源追踪），彻底封堵原始 Builder 写入、`Connection::table()` 与直调事务绕过。
  - **分页、排序与校验**：
    - `applySort()` 校验 `SORTABLE_COLUMNS` 白名单与 `asc|desc`，非法抛 422；当排序字段非主键时自动追加 `orderBy(static::PK, $direction)` 保证翻页稳定。
    - `paginate()` 严格校验整数型 `page >= 1` 与 `1 <= page_size <= 100`（拒绝小数字符串、非数字、布尔、数组、越界值 -> 抛 422），返回纯关联数组 `{ items, total, page, page_size }`。
    - `BaseValidator extends Webman\Validation\Validator` 重写 `validate()`，失败时抛出 HTTP `422` `app\common\exception\ValidationException`（附完整字段 `errors`）；提供 `PaginationValidator` 与 `BaseTable::paginate()` 双重兜底。
  - **Phinx 迁移基座**：`backend/phinx.php` 读取 `DB_*` 环境变量，迁移目录 `backend/database/migrations/`，字符集 `utf8mb4`。

### 4. HTTP 契约、框架 404/405 适配、鉴权中间件、CORS 与可观测性
- **决策**：
  - **全局中间件链（`config/middleware.php`）**：
    1. `RequestIdMiddleware`：校验入站 `X-Request-Id`（`/^[A-Za-z0-9._-]{8,64}$/`）或生成 32 位十六进制 ID，存入当前 `$request` 属性与 `Webman\Context`（供日志与失败处理器读取，请求结束自动销毁），写入响应头 `X-Request-Id`。
    2. `CorsMiddleware`：读取环境变量 `CORS_ALLOWED_ORIGINS`（逗号分隔精确白名单）。为空时不输出宽松跨域头；非空且请求 `Origin` 命中白名单时，处理 `OPTIONS` 预检（204）、允许 `GET, POST, PUT, PATCH, DELETE, OPTIONS` 与 `Authorization, Content-Type, X-Request-Id` 请求头，并强制输出 `Access-Control-Expose-Headers: X-Request-Id` 与 `Vary: Origin`。
    3. `AuthMiddleware`：显式公开路由（如 `GET /api/v1/health`）放行；其余路由调用 `AuthenticatorInterface::authenticate($request)`（基座默认绑定 `DenyAllAuthenticator` 抛 `AuthException` 401），通过后将无 `readonly` 的 `AuthContext` 挂在 `$request` 属性。
    4. `PermissionMiddleware`：检查非公开路由绑定的权限码（`<module>:<resource>:<action>`），除显式调用 `RouteMeta::allowAuthenticatedOnly()` 的仅登录路由外，缺失权限码声明或当前身份无该权限码均默认拒绝并抛 `ForbiddenException` 403；另提供 `DataScopeGuard` 辅助类供后续单条读/改/删校验对象归属与数据范围。
  - **统一异常渲染与框架异常显式适配（`app\common\exception\Handler`）**：
    - **绝不**对框架异常委托 `parent::render()` 或 `$exception->render()`（避免 Webman `PageNotFoundException` 返回 HTTP 200 或 HTML）。
    - 显式映射表：
      - `app\common\exception\ValidationException` / `support\validation\ValidationException` / `support\exception\InputTypeException` / `support\exception\InputValueException` / `support\exception\MissingInputException` -> HTTP `422`（带 `errors`）
      - `app\common\exception\AuthException` -> HTTP `401`
      - `app\common\exception\ForbiddenException` -> HTTP `403`
      - `app\common\exception\NotFoundException` / `support\exception\PageNotFoundException` / `support\exception\NotFoundException` / `Illuminate\Database\RecordNotFoundException` -> HTTP `404`
      - `app\common\exception\MethodNotAllowedException` -> HTTP `405`
      - `app\common\exception\BusinessException` -> 自定义 4xx 状态码
      - 其余 `Throwable` -> HTTP `500`（`app.debug === false` 时仅输出脱敏消息，绝不泄露堆栈/SQL/路径）
    - `Handler` 兜底读取或生成 `X-Request-Id` 并写入错误响应头，保证中间件前置异常同样携带 `X-Request-Id`。
    - `config/route.php` 注册 `Route::fallback(...)`（附 `RequestIdMiddleware` + `CorsMiddleware`），内部直接复用 `Webman\Route::dispatch()`（FastRoute）区分真实 404 与 405，统一返回 JSON 信封。
  - **响应信封、序列化与日志脱敏**：
    - `JsonResponder` 输出 `{ code, msg, data }`（422 附 `errors`），响应体不含 `request_id`；`JsonSerializer` 规范化 `DateTimeInterface` -> `Asia/Shanghai` ISO 8601、大整数（`abs > 9007199254740991`）-> string、保留 `null`。
    - `SensitiveDataProcessor`（Monolog Processor）递归将 `password|passwd|secret|token|authorization|cookie|api_key|private_key`（不区分大小写）脱敏为 `***`，并附加当前 `X-Request-Id`。
    - 环境变量配置 + `backend/.env.example`（`APP_DEBUG=false`）；Redis 键规范 `bird:<module>:<entity>:<id>` 且强制 TTL。

### 5. 后端工具链、AST 架构测试、真实 MySQL 集成测试与 PHP 8.5 容器
- **决策**：
  - **PHP-CS-Fixer（`.php-cs-fixer.dist.php`）**：扫描 `app/common`、`app/module`、`tests`、`database/migrations`（排除 `app/process/Monitor.php`），启用 `@PER-CS2.0` + `declare_strict_types => true`，禁用任何自动加 `readonly` 规则；提供 `composer cs-fix` 与只检不改 `composer cs-check`。
  - **PHPStan（`phpstan.neon`，level 7+）**：引入自定义规则 `ForbidReadonlyRule`（禁 `readonly class` / 属性）与 `ForbidRawBuilderWriteRule`（禁 `BaseTable` 外直接调用 Builder 写方法）。
  - **AST 级 Pest Architecture Tests（`tests/Arch/ArchitectureTest.php`）**：显式依赖 `nikic/php-parser` 并使用 `NodeVisitor\NameResolver` 解析每个文件的完整 AST 符号引用（覆盖顶层 `use`、内联 `\app\module\...` 全限定类名、`new`、静态调用、`::class`、`extends`/`implements`、参数/返回/属性类型）：
    - 拦截：`declare(strict_types=1)` 缺失、`readonly`、`support\Model`/Eloquent、`BaseTable` 外调用 `Db::table`/`->table(`、`BaseTable` 外调用 Builder 写方法、`app/module/` 外直接调 `Db::transaction()`/`beginTransaction()`、`Controller` 引用 `Db`/`*Table`、`*Table` 声明静态属性、请求路径 `exit`/`die`/`dd`/`dump`/`var_dump`/`print_r`/`echo` 及超全局变量、跨模块引用未在 `requires` 声明的模块或对方非 `api/`/`event/` 目录、`app/common/` 反向引用 `app/module/`。
    - 豁免：`app/process/Monitor.php`、CLI 命令入口与 Pest 测试回调；针对 FQCN 跨模块绕过与原始 Builder 写入绕过编写专门反例夹具测试验证必然报错。
  - **单元测试 + 真实 MySQL 集成测试双轨**：
    - `composer test`：默认运行快速单元与 AST 架构测试（不含 `--group=integration`），本机无 MySQL 亦可秒级通过。
    - `composer test:integration`：运行 `tests/Integration/DatabaseAndTransactionTest.php`（`@group integration`），连接隔离 MySQL 实例，创建并自动清理测试专用临时表（不引入生产业务表），端到端验证：Phinx 迁移配置/建表与回滚冒烟、`BaseTable` 真实分页计数与纯关联数组返回、可写白名单与 `updateWhere`、主排序+主键稳定排序、`EventBus` 监听器异常触发真实回滚、混合嵌套事务、内层 savepoint 局部回滚被外层捕获及外层真实提交后回调按序触发。
  - **容器运行环境升级（`backend/Dockerfile`）**：
    - 基础镜像从 `php:8.3.22-cli-alpine` 升级为 `php:8.5-cli-alpine`，修复原第 14 行缺少 `&&` 的 `RUN` 语句，安装必需扩展（`pdo_mysql`、`pcntl`、`posix`、`redis`，PHP 8.5 已内置 opcache），校验 `docker-compose.yml` 兼容；验收时验证容器镜像构建、`php -v` >= 8.5、扩展清单、`composer check-platform-reqs` 与 Webman 启动自检。

### 6. 前端模块化壳层、浏览器联调代理、状态分层与 ESLint 边界防环
- **决策**：
  - **构建、代理与联调策略**：
    - `frontend/` 使用 pnpm + Rsbuild 2.x + React 19 + TS（`strict: true`、`noUncheckedIndexedAccess: true`、`@/*` 别名）+ Tailwind CSS + shadcn/ui。
    - **同源代理默认方案**：`frontend/rsbuild.config.ts` 配置开发服务器代理 `server.proxy['/api'] -> process.env.DEV_API_PROXY_TARGET ?? 'http://127.0.0.1:8787'`；生产环境推荐经 Nginx/网关同源反代 `/api`；HTTP Client 默认以 `import.meta.env.PUBLIC_API_BASE_URL ?? ''` 拼接路径（默认空串即同源 `/api/...`），跨域部署时结合后端 `CORS_ALLOWED_ORIGINS` 与 `Access-Control-Expose-Headers: X-Request-Id` 即可在浏览器读取 `X-Request-Id`。
  - **模块注册表、HTTP Client、竞态与防重**：
    - `src/common/module/` 提供 `createModuleRegistry`（检测重复模块名/权限码并动态聚合路由与菜单），`src/modules/index.ts` 为全前端唯一模块装配入口。
    - `src/common/http/` 基于原生 `fetch` + `AbortSignal` 封装，并通过 `authBridge.ts` 与 `AuthProvider` 生命周期实时桥接：默认导出的 `httpClient`（及 `useHttpClient()`）自动注入当前会话 `Authorization` Token、透传/读取 `X-Request-Id`、解包 `{ code, msg, data }`、在 HTTP 401 时自动调用 `clearSession()` 清理认证态、在 HTTP 422 时抛出 `ApiValidationError`。
    - 服务端状态用 `@tanstack/react-query`（天然 `signal` 取消竞态），客户端 UI 状态用轻量 Context；提供 `useSubmitLock`、`useRaceSafeRequest`、Zod + React Hook Form 422 映射、`PermissionGuard`/`RouteGuard` 与 `StateViews`（加载/空/错/403）。
  - **ESLint Flat Config（`eslint.config.js`）完整边界分类**：
    - `@typescript-eslint/no-explicit-any: 'error'` + `eslint-import-resolver-typescript` 解析 `@/*`。
    - `eslint-plugin-boundaries` 显式定义 **6 类元素**（顺序优先匹配具体路径）：
      1. `ui`：`src/components/ui/**`（仅可引 `ui` 与 `common/utils/cn`）
      2. `common`：`src/common/**`（禁止引 `app`、`module-registry`、`module-public`、`module-internal`）
      3. `module-registry`：`src/modules/index.ts`（**独立分类的装配入口**：允许引 `module-public` 与 `common`，**严禁**引 `module-internal`）
      4. `module-public`：`src/modules/*/index.ts`（仅可引自身模块、`common`、`ui` 及其他 `module-public`）
      5. `module-internal`：`src/modules/*/**` 排除 `index.ts`（仅可引自身模块、`common`、`ui` 及其他 `module-public`，严禁跨模块深路径引用其他 `module-internal`）
      6. `app`：`src/app/**`（允许引 `common`、`ui`、`module-registry`，严禁直接引 `module-internal`）
    - `eslint-plugin-import-x` 启用 `import-x/no-cycle` 禁环依赖；编写自动化测试对合法装配（`src/modules/index.ts` 引 `modules/<demo>/index.ts`）放行、对非法深路径引用和循环引用报错进行正反验证。

### 7. 闭合的 CI 流水线（`.github/workflows/ci.yml`）
- **决策**：
  - **锁文件与版本锁定**：
    - OpenSpec 校验锁定精确版本 `@fission-ai/openspec@2.3.0`，执行 `openspec validate --all --strict`。
    - 后端安装执行 `composer validate --strict` 与 `composer install --no-interaction --prefer-dist`（检出并验证 `composer.lock` 同步）。
    - 前端安装执行 `pnpm install --frozen-lockfile`。
  - **共享契约联动范围判断（`scripts/ci/classify-changes.sh`）**：
    - `changes` job 基于路径检测输出 `run_backend`、`run_frontend`、`run_docker`：
      - 修改 `openspec/**`、`.github/**`、`scripts/ci/**`，或触及共享契约路径（`backend/app/common/{http,exception,validation,auth}/**`、`backend/app/common/database/BaseTable.php`、`backend/app/module/*/module.php`、`backend/app/module/*/permissions.php`、`backend/app/module/*/api/**`、`backend/app/module/*/controller/**`、`backend/app/module/*/routes.php`、`backend/config/route.php`、`frontend/src/common/{http,types,auth}/**`、`frontend/src/modules/index.ts`、`frontend/src/modules/*/index.ts`）时，强制 `run_backend=true` **且** `run_frontend=true`！
      - 触及 `backend/Dockerfile`、`backend/docker-compose.yml` 或 `backend/composer.*` 时设置 `run_docker=true` 执行容器构建、扩展校验与实际启动 Webman 请求 `/api/v1/health` 与 `/index/index` 404 验收。
  - **真实 MySQL 服务与全套门禁**：
    - `backend-gates` 挂载 `mysql:8.0` service container，依次执行 `composer cs-check`、`composer analyse`、`composer test`、`composer test:integration`（含 Phinx 真实 `migrate`/`rollback` 冒烟）。
    - `frontend-gates` 依次执行 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`。
  - **稳定聚合阻断检查 `ci-gate`（GitHub 显示名 `CI Gate (Required)`，`scripts/ci/evaluate-ci-gate.sh`）**：
    - 聚合任务 `ci-gate`（`if: always()`，`needs: [changes, openspec-validate, backend-gates, frontend-gates, backend-docker]`）强制要求 `changes` 与 `openspec-validate` 均为 `success`，并逐项核对 `need=true` 的业务 job 必须为 `success`（`skipped` 亦判失败），仅 `need=false` 时允许 `skipped`。GitHub 分支保护将显示名 **`CI Gate (Required)`**（对应 job ID `ci-gate`）设为唯一 Required Status Check。

## Risks / Trade-offs

- **[Risk] PHP 8.5.13 刚发布，部分开发依赖（PHPStan / Pest / PHP-CS-Fixer / Phinx）或 Alpine `php:8.5-cli-alpine` 扩展包可能存在版本兼容细节** → 安装阶段锁定实测兼容 PHP 8.5 的稳定版本并在本机与容器构建中运行完整验证。
- **[Risk] 本机 WSL 环境可能未运行本地 MySQL 或 Docker 守护进程** → 单元测试 `composer test` 不依赖 MySQL 秒级运行；`composer test:integration` 在 CI 的 MySQL 8 服务容器中强制必跑（本机有 MySQL 时同样可直接运行）；Dockerfile 检查在 CI 自动构建并在本机有 Docker 时同步验证。
- **[Risk] `RequestTransactionManager` 挂载到连接池连接上若清理遗漏会导致跨请求污染** → 绑定至当前请求的 `Webman\Context` 并在 `Context::onDestroy()` 中显式解绑连接上的 manager 及清空回调队列，同时通过连续请求测试验证零泄漏。
- **[Risk] `eslint-plugin-boundaries` 对 `src/modules/index.ts` 与 `src/modules/*/index.ts` 的 glob 顺序敏感** → 按最具体到最宽泛顺序声明 `element-types`，并用自动化正反例测试校验 `src/modules/index.ts` 放行合法公共导出、拦截内部深路径。
- **[Risk] 禁用 Webman 默认路由后原 `IndexController` 模板欢迎页不可访问** → 属于预期 BREAKING 安全基线，已以显式公开路由 `GET /api/v1/health` 与统一 404/405 JSON 兜底替代。

## Migration Plan

1. **安全隔离残留文件**：在 `temp/` 下生成唯一时间戳+随机后缀目录 `temp/quarantine-<UTC-timestamp>-<rand>/`；移动前对 `backend/app/model/Test.php` 与根级 `package-lock.json` 执行绝对路径解析（`realpath`）、确认位于 `/www/bird-admin` 工作区内、确认为普通文件（非符号链接/重解析点、无通配符）、确认目标隔离路径尚不存在，按原相对路径移入；移动后验证源路径已消失且隔离目标完整存在。
2. **后端基座与容器上线**：升级 `backend/composer.json`（PHP 8.5 + 依赖含 `nikic/php-parser`）与 `backend/Dockerfile` -> 落地 `.env.example`、环境变量配置与 `phinx.php` -> 落地 `app/common/`（HTTP 契约、框架异常适配、CORS、日志脱敏、鉴权、`BaseTable`、受控写方法、`RequestTransactionManager`、`TransactionManager`、`EventBus`、`ModuleRegistry`）-> 启用 `config/{bootstrap,middleware,exception,log,route}.php` -> 落地 PHP-CS-Fixer、PHPStan 自定义规则、Pest 单元/AST 架构测试与 MySQL 集成测试。
3. **前端基座与联调上线**：初始化 `frontend/`（Rsbuild 2.x 含 `/api` 代理、Tailwind 语义 Token、shadcn/ui）-> 落地 `src/common/`、`src/modules/index.ts` 与 `src/app/` -> 配置 ESLint 6 类边界防环与 Vitest 测试 -> 验证前后端 `/api/v1/health` 联调与响应头 `X-Request-Id`。
4. **CI 与门禁收尾**：提交 `.github/workflows/ci.yml`（含 `ci-gate` 聚合检查与 MySQL 8 服务）与根 `.gitignore`，跑通全套门禁与 `openspec validate init-infrastructure --strict`。
5. **回滚策略**：绿地项目首次基础设施初始化，无生产数据迁移，回滚直接还原对应 Git 提交即可。
