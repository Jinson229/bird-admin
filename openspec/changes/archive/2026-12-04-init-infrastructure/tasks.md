# Tasks

## 1. 仓库安全清理、环境变量、PHP 8.5 容器与后端工具链基座

- [x] 1.1 生成唯一隔离目录 `temp/quarantine-<UTC-timestamp>-<rand>/`，对 `backend/app/model/Test.php` 与根级空 `package-lock.json` 逐一执行 `realpath` 绝对路径校验（确认在 `/www/bird-admin` 工作区内、为普通文件而非符号链接/重解析点、目标隔离路径尚不存在），保留原相对路径移入隔离目录并新增根级 `.gitignore`（忽略 `temp/`、`.env`、`node_modules/`、`dist/`），验证源路径均不存在且隔离路径目标完整存在
- [x] 1.2 更新 `backend/composer.json`：将 PHP 要求提升至 `>=8.5`，安装运行依赖 `vlucas/phpdotenv`、`robmorgan/phinx` 与开发依赖 `friendsofphp/php-cs-fixer`、`phpstan/phpstan`、`pestphp/pest`、`nikic/php-parser`，配置 `cs-fix`、`cs-check`、`analyse`、`test`（单元与架构测试）与 `test:integration`（真实 MySQL 集成测试）脚本，并在 `backend/` 验证 `composer validate --strict` 与依赖安装成功
- [x] 1.3 新增 `backend/.env.example` 与 `backend/app/common/config/Env.php`，改造 `backend/config/{app,database,redis}.php` 从环境变量读取密钥与连接配置（默认 `APP_DEBUG=false`、保持 `controller_reuse => false` 与 `Asia/Shanghai`），新增 `backend/phinx.php` 与 `backend/database/migrations/.gitkeep`，编写 Pest 单元测试验证 `Env` 与 `phinx.php` 正确读取环境变量且不含明文密钥
- [x] 1.4 配置 `backend/.php-cs-fixer.dist.php`（`@PER-CS2.0`、`declare_strict_types => true`、禁引入 `readonly`、排除 `app/process/Monitor.php`）、`backend/phpstan.neon`（level 7+ 并注册自定义规则 `ForbidReadonlyRule` 与 `ForbidRawBuilderWriteRule`）以及 `backend/phpunit.xml` + `backend/tests/Pest.php`，编写规则反例测试验证两条 PHPStan 自定义规则可准确拦截 `readonly` 与原始 Builder 写入，并验证 `composer cs-check`、`composer analyse`、`composer test` 基线可执行
- [x] 1.5 升级 `backend/Dockerfile` 基础镜像至 `php:8.5-cli-alpine`，修复原第 14 行缺少 `&&` 的构建命令并安装 `pdo_mysql`、`pcntl`、`posix`、`redis` 等必需扩展，核对 `backend/docker-compose.yml` 兼容性；验证 Dockerfile 语法与镜像构建（若本机有 Docker 守护进程则实测镜像内 `php -v` >= 8.5、扩展清单、`composer check-platform-reqs` 与 Webman 启动自检，同时在 CI 强制执行）

## 2. 后端 HTTP 契约、框架异常适配、鉴权与跨域可观测性

- [x] 2.1 实现 `backend/app/common/http/JsonSerializer.php`（ISO 8601 `Asia/Shanghai`、超 JS 安全整数 `> 9007199254740991` ID 转字符串、显式保留 `null`）与 `JsonResponder.php`（输出 `{ code, msg, data }`，422 附 `errors`，体中不含 `request_id`），编写 Pest 单元测试验证全部序列化与信封用例通过
- [x] 2.2 实现异常体系（`BusinessException`、`ValidationException` 422、`AuthException` 401、`ForbiddenException` 403、`NotFoundException` 404、`MethodNotAllowedException` 405）与 `backend/app/common/exception/Handler.php` 并挂入 `backend/config/exception.php`，显式适配框架 `support\exception\PageNotFoundException`、`support\exception\NotFoundException`、`Illuminate\Database\RecordNotFoundException`、`InputTypeException`、`InputValueException`、`MissingInputException` 与 `support\validation\ValidationException`（不委托框架默认返回 HTTP 200 的渲染），编写 Pest 测试验证在 `Accept: application/json` 与普通请求下均返回真实 HTTP 404/405/422、非调试模式屏蔽堆栈/SQL 以及中间件前后异常响应头均携带 `X-Request-Id`
- [x] 2.3 实现 `backend/app/common/log/SensitiveDataProcessor.php` 并挂入 `backend/config/log.php`（递归脱敏 `password`/`token`/`secret`/`authorization` 等敏感字段并注入 `X-Request-Id`），编写 Pest 单元测试验证嵌套上下文脱敏且保留 `X-Request-Id` 与非敏感字段
- [x] 2.4 实现 `RequestIdMiddleware`、`CorsMiddleware`（受 `CORS_ALLOWED_ORIGINS` 控制，处理 `OPTIONS` 预检、放行 `Authorization`/`Content-Type`/`X-Request-Id` 并设置 `Access-Control-Expose-Headers: X-Request-Id`）、`AuthContext`、`AuthenticatorInterface`、`DenyAllAuthenticator`、`AuthMiddleware`、`PermissionMiddleware` 与 `DataScopeGuard` 并配置 `backend/config/middleware.php`；改造 `backend/config/route.php` 调用 `Route::disableDefaultRoute()`、注册统一 JSON 404/405 `Route::fallback(...)` 与显式公开探针 `GET /api/v1/health`，编写 Pest 特性测试验证未知路径与默认路由返回真实 HTTP 404（非 200/500）、不支持方法返 405、受保护路由默认 401/403、连续请求 `AuthContext` 隔离、对象归属校验返 403、跨域头暴露 `X-Request-Id` 以及 `GET /api/v1/health` 返回 200 + `X-Request-Id`

## 3. 后端无 ORM 数据访问、受控写入、三维隔离事务与校验基座

- [x] 3.1 实现 `backend/app/common/validation/BaseValidator.php`（适配 `webman/validation` 失败抛出 HTTP `422` `ValidationException` 含完整字段 `errors`）与 `PaginationValidator.php`，编写 Pest 测试验证多字段错误明细及 `page`/`page_size` 非法值均抛出 422
- [x] 3.2 实现 `backend/app/common/database/BaseTable.php`（全项目唯一调用 `support\Db::connection()->table()` 的静态无状态基类），包含只读 `query()`/`queryAs()`、`col()`、`filterWritable()` 及受控写方法 `insert()`/`insertGetId()`/`updateById()`/`updateWhere()`/`deleteById()`/`deleteWhere()`（所有插改含 `updateWhere()` 均强制可写白名单过滤，条件写删禁止空条件）、`applySort()` 可排序白名单 + 主键次级稳定排序、`paginate()` 双重校验 `1..100` 与 422 兜底及纯关联数组返回，使用内存 `Connection` + `MySqlGrammar` 替身编写 Pest 单元测试覆盖查询隔离、可写/排序白名单、`updateWhere()` 过滤与空条件拦截、默认分页、`page_size > 100`/`< 1`/`page < 1`/非整数返 422、空列表与稳定排序
- [x] 3.3 实现 `backend/app/common/database/RequestTransactionManager.php`（继承 `DatabaseTransactionsManager` 并挂载至当前请求 `Webman\Context`，`Context::onDestroy()` 自动解绑连接并清理）、`AfterCommitFailureHandlerInterface`（含默认结构化告警实现）与 `TransactionManager.php`（统一事务入口与 `afterCommit()`），编写 Pest 单元测试覆盖普通提交/回滚、混合嵌套事务（`Connection::transaction()` 与 `TransactionManager::run()` 双向嵌套）、内层局部回滚被外层捕获仅丢弃内层回调、连续请求与多连接隔离、以及单个提交后回调失败不阻断后续回调并触发失败处理器

## 4. 后端模块化运行、同步事件、AST 架构门禁与真实 MySQL 集成测试

- [x] 4.1 实现 `backend/app/common/event/EventBus.php`（启动期只读装配 `[Class::class, 'method']`、Webman DI 容器解析无状态监听器、确定性顺序执行、异常向上传播、兼容 Fiber 的递归深度保护），编写 Pest 单元测试验证执行顺序、监听器异常传播以及超深度递归拦截
- [x] 4.2 实现 `backend/app/common/module/ModuleRegistry.php` 与 `ModuleBootstrap.php` 并接入 `backend/config/bootstrap.php` 与 `backend/config/route.php`（建立空目录 `backend/app/module/.gitkeep`），使用测试夹具目录编写 Pest 测试验证合法拓扑加载、重复模块名、重复路由、重复权限码、非法跨层依赖、`business` 同层默认拒绝、DAG 环检测、缺失依赖及无效监听器均 fail-fast 报错
- [x] 4.3 基于 `nikic/php-parser` 与 `NameResolver` 编写 `backend/tests/Arch/ArchitectureTest.php` 进行 AST 级全符号检查（覆盖顶层 `use`、全限定类名 FQCN、`new`、静态调用、`::class`、继承实现与类型声明），强制校验：`declare(strict_types=1)`、禁 `readonly`、禁 `support\Model`/Eloquent、仅 `BaseTable` 可调 `Db::table`、仅 `BaseTable` 可调 Builder 写方法、仅 `TransactionManager` 可直调事务方法、`Controller` 禁碰 `Db`/`*Table`、`*Table` 零静态属性、`app/common/` 与 `app/module/` 禁 `exit`/`die`/`dd`/`dump`/`var_dump`/`print_r`/`echo` 及超全局变量、跨模块仅引用已声明 `requires` 的 `api/` 与 `event/`、`app/common/` 禁反向引用 `app/module/`（豁免 `app/process/Monitor.php` 与测试回调）；编写专门反例夹具测试验证内联 FQCN 跨模块绕过与 `XxxTable::query()->update(...)` 绕过写入必然被拦截，运行 `composer test` 验证全绿
- [x] 4.4 编写真实 MySQL 集成测试 `backend/tests/Integration/DatabaseAndTransactionTest.php`（`@group integration`，通过 `composer test:integration` 运行），在测试期使用隔离专用临时表（不新增生产业务表，测试后自动清理）端到端验证：Phinx 迁移配置与建表/回滚冒烟、`BaseTable` 真实分页计数与纯关联数组返回、可写白名单与 `updateWhere()`、稳定排序、`EventBus` 监听器异常触发真实 MySQL 事务回滚、混合嵌套事务、内层 savepoint 局部回滚被外层捕获及外层真实提交后回调按序执行；确认无 MySQL 环境变量时测试组清晰提示，在配置 MySQL（及 CI 服务容器）环境下全绿通过

## 5. 前端工程、开发代理、主题 Token、shadcn/ui 与 ESLint 6 类边界基座

- [x] 5.1 使用 `pnpm` 在 `frontend/` 初始化 React + TypeScript（`strict: true`、`noUncheckedIndexedAccess: true`、`@/*` 别名）+ Rsbuild 2.x 工程，在 `rsbuild.config.ts` 配置开发环境 `/api` 同源代理（目标可由 `DEV_API_PROXY_TARGET` 覆盖，默认 `http://127.0.0.1:8787`）与 `PUBLIC_API_BASE_URL` 环境变量约定，配置 `typecheck`、`lint`、`test`、`build` 脚本，验证 `pnpm typecheck` 与 `pnpm build` 通过
- [x] 5.2 接入 Tailwind CSS 与 shadcn/ui（`components.json`、`src/styles/globals.css` 明暗语义 CSS 变量、`src/common/utils/cn.ts`、`src/components/ui/{button,card,skeleton,badge,separator}.tsx`）及 `src/common/theme/ThemeProvider.tsx`，配置 Vitest + React Testing Library 并编写测试验证明暗主题切换更新根文档属性并持久化
- [x] 5.3 配置 `frontend/eslint.config.js`（`typescript-eslint` 禁 `any`、`eslint-import-resolver-typescript` 解析 `@/*`、`eslint-plugin-boundaries` 完整定义 6 类元素：`ui`、`common`、`app`、`module-registry` 对应 `src/modules/index.ts`、`module-public` 对应 `src/modules/*/index.ts`、`module-internal` 对应模块内部文件；`eslint-plugin-import-x` 启用 `no-cycle`），编写自动化 ESLint 规则校验测试验证 `src/modules/index.ts` 合法引用模块公共导出放行，而 `src/modules/index.ts` 或模块引用内部深路径、`common` 反向引用 `modules`、`ui` 耦合业务以及循环引用均触发 Lint 报错，确认 `pnpm lint` 通过

## 6. 前端公共基座、模块壳层与交互验证

- [x] 6.1 实现 `frontend/src/common/types/api.ts`、`src/common/http/{errors.ts,client.ts}`（默认同源 `/api` 前缀并支持 `PUBLIC_API_BASE_URL` 覆盖、Token 注入、`X-Request-Id` 透传与响应头读取、`{ code, msg, data }` 解包、401 统一回调、422 字段 `errors` 提取、`AbortSignal` 支持）以及 `src/common/hooks/{useSubmitLock.ts,useRaceSafeRequest.ts}`，编写 Vitest 测试覆盖 200 解包与 `X-Request-Id` 读取、自定义 base URL、401/422 错误处理、连续筛选竞态取消旧响应与防重复提交锁定/释放
- [x] 6.2 实现 `frontend/src/common/auth/{AuthProvider.tsx,PermissionGuard.tsx,RouteGuard.tsx}`、`src/common/components/StateViews.tsx`（加载态、空态、带重试错误态、403 无权限态）及表单 Zod + 422 错误回填工具，编写 Vitest + RTL 测试验证权限码显隐、无权路由拦截渲染 403、四种状态视图渲染与表单校验/422 回填交互
- [x] 6.3 实现 `frontend/src/common/module/{types.ts,registry.ts}`、`frontend/src/modules/index.ts` 及 `frontend/src/app/{App.tsx,router.tsx,providers/AppProviders.tsx,layouts/AdminLayout.tsx}`（集成 TanStack Query 与 React Router，动态渲染注册表路由与权限过滤菜单），编写 Vitest 测试验证模块路由/菜单动态挂载与重复模块名冲突拦截

## 7. 闭合 CI 流水线、前后端联调与全范围门禁验收

- [x] 7.1 新增 `.github/workflows/ci.yml` 与 `scripts/ci/{classify-changes.sh,evaluate-ci-gate.sh}`：锁定 `@fission-ai/openspec@2.3.0` 执行 `openspec validate --all --strict`；按路径与共享契约规则联动触发双端门禁（改动 `openspec/**`、`.github/**`、`scripts/ci/**`、`backend/app/module/*/module.php`、`permissions.php` 或前后端共享 HTTP/异常/校验/路由/API 契约路径时双端同跑）；后端 job 校验 `composer validate --strict`、`composer install --no-interaction --prefer-dist`、挂载 `mysql:8.0` 服务容器运行 `composer cs-check` / `composer analyse` / `composer test` / `composer test:integration`（含 Phinx `migrate`/`rollback`）；前端 job 执行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`；容器 job 在改动 `Dockerfile`/`composer.*` 时构建并校验 PHP 8.5、扩展及真实启动 Webman 探针；新增 `ci-gate`（显示名 `CI Gate (Required)`，`if: always()`，`needs` 包含 `changes` 且严格核对 `need=true -> success`）作为分支保护唯一 Required Check，并校验工作流 YAML 语法与脚本行为测试全绿
- [x] 7.2 执行前后端浏览器/开发代理联调验收：同时启动本地后端服务与前端 Rsbuild 开发服务器，验证通过前端 `/api/v1/health` 代理路径（及启用 `CORS_ALLOWED_ORIGINS` 跨域场景）均能收到 HTTP 200 `{ code: 0, msg: "ok", data: { status: "ok", timestamp } }` 并在客户端成功读取响应头 `X-Request-Id`，同时验证未知路径 `/api/v1/not-found` 返回真实 HTTP 404 与 `X-Request-Id`
- [x] 7.3 执行全范围最终门禁验收：在仓库根目录运行 `openspec validate init-infrastructure --strict`，在 `backend/` 依次运行 `composer cs-check`、`composer analyse`、`composer test`（并在可用 MySQL 环境下运行 `composer test:integration`），在 `frontend/` 依次运行 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`，确认全部以退出码 `0` 通过且工作区无残留调试代码

## Workflow follow-up

- 待所有实现与门禁验收通过后，执行变更归档并同步主 specs，并在 GitHub 仓库分支保护中将 `CI Gate (Required)`（对应 job ID `ci-gate`）设为必需状态检查。
