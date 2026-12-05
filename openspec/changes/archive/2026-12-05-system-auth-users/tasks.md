# Tasks

## 1. 数据库迁移、超管 Seed 与后端基座小幅扩展

- [x] 1.1 创建 `sys_user` 表 Phinx 迁移文件（`backend/database/migrations/*_create_sys_user_table.php`，含 `id`、`username` 唯一索引、`password_hash`、`nickname`、`email`、`phone`、`dept_id` 可空与索引、`status` 与索引、`is_super_admin`、`session_version` 默认 `1`、`remark`、`last_login_at`、`last_login_ip`、`created_at`、`updated_at`，不含 `created_by` 与 `deleted_at`），并验证在测试数据库执行 `phinx migrate` 与指定目标版本 `phinx rollback` 均成功。
- [x] 1.2 创建幂等超级管理员初始化 Seed（`backend/database/seeds/SuperAdminSeeder.php`）并更新 `backend/.env.example`（补充 `ADMIN_INIT_USERNAME`、`ADMIN_INIT_PASSWORD`、认证 TTL 与 `TEST_REDIS_*` 占位说明）；编写 Pest 测试验证首次写入启用态超管、同名启用态超管重复执行幂等跳过、未配置密码/密码不足 8 位及同名账号存在但非启用态超管时均抛错中止。
- [x] 1.3 在 `backend/app/common/exception/` 新增 `ConflictException`（HTTP 409 / `40900`）、`TooManyRequestsException`（HTTP 429 / `42900`）与 `ServiceUnavailableException`（HTTP 503 / `50300`），扩展 `backend/app/common/auth/AuthContext.php` 支持请求级 `?string $tokenHash`，并在 `backend/app/common/http/` 补充 `JsonSerializer::formatDateTime()`（MySQL `DATETIME` 字符串按 `Asia/Shanghai` 转 ISO 8601 且保留 `null`）；客户端 IP 与 JSON 入参直接复用 Webman 原生 `Request::getRealIp(true)` 与 `Request::post()`，并编写 Pest 单元测试验证全部异常信封、时间格式化、原生 `getRealIp(true)` 防伪造及 `AuthContext` 跨请求零残留。

## 2. 后端 `system` 模块表类、校验器、非阻断事件与 Redis 强一致会话链路

- [x] 2.1 建立 `backend/app/module/system/module.php`（`name: system`、`layer: core`、`requires: []`、`routes`、7 个 `system:user:*` 权限码与空 `listeners`）、`enum/UserStatus.php` 与静态无状态 `table/UserTable.php`（显式声明 `DEFAULT_COLUMNS` 不含 `password_hash`、`AUTH_COLUMNS`、`SUMMARY_COLUMNS`、`WRITABLE_COLUMNS` 不含 `id`/`is_super_admin`/`session_version`、`SORTABLE_COLUMNS`，并提供 `normalizeRow()`、`escapeLike()`、`incrementSessionVersion()` 与 `updateLoginIfVersionMatches()` 受控静态方法），通过 Pest 单元测试与 `ArchitectureTest` 验证零 `static` 属性、ISO 8601/布尔类型规范化与禁用 `SELECT *`。
- [x] 2.2 实现全部独立校验器（`LoginValidator`、`ChangePasswordValidator`、`UserListValidator`、`UserValidator` 复用 `webman/validation` 原生 `$rules` + `create`/`update` 场景、`ResetPasswordValidator`），明确落地 `username` 规范化小写（`^[A-Za-z0-9_-]{3,64}$`）、`nickname`（1..64）、`status`（0/1）、`email`/`phone` 可选可 `null` 且拒绝空串 `""`、`remark`（<=255）、`new_password` + `new_password_confirmation` 及分页 1..100 与白名单排序规则；编写 Pest 单元测试覆盖合法入参及全部 HTTP 422 字段明细分支。
- [x] 2.3 定义认证事件类（`AdminLoginSucceededEvent`、`AdminLoginFailedEvent`、`AdminLoggedOutEvent`，不使用 `readonly`），直接基于 Webman 原生 `support\Redis::connection()`（`Illuminate\Redis\Connections\Connection`）实现 `RedisSessionStore`（`token:{sha256}` 含 `session_version`、`user_tokens:{uid}` `ZSET` 过期索引在签发/续期/登出同步 `ZADD`/`ZREM` + `ZREMRANGEBYSCORE` + `EXPIRE(ttl+60)`、`ctx:{uid}` 权限与版本缓存）及 `LoginRateLimiter`（单条 Lua 脚本原子递增 15 分钟计数窗口并在第 5 次失败时设置独立 15 分钟 `login_lock` 键）；编写 Pest 单元测试覆盖多端并存、索引同步续期与过期成员清理、单端登出、全量吊销、版本不匹配拒签与独立锁限流。
- [x] 2.4 实现 `RedisTokenAuthenticator`（核对令牌哈希、`session_version` 与启用状态，Redis 异常时 fail-closed 抛 `ServiceUnavailableException`）、`AuthService`（登录行锁条件更新与签发前后版本双复核防并发改密/禁用签发、统一 `login.data.user` 与 `/me` 字段结构、改密事务行锁递增 `session_version` 后同步清理 Redis 失败返 HTTP 503、登录成功事件在提交与签发复核通过后非阻断派发及登录失败/登出事件经 `dispatchNonBlockingEvent` 隔离异常）并在 `backend/config/dependence.php` 替换 `DenyAllAuthenticator`；编写 Pest 单元测试验证上述主路径、监听器抛错不改变 200/401/429 响应及吊销遇存储异常返 HTTP 503。

## 3. 后端管理员管理服务、显式门面 `UserApi`、路由与真实 MySQL/Redis 集成测试

- [x] 3.1 实现无状态 `UserService`（分页列表 + 转义通配符模糊筛选/精确状态过滤/白名单主键次级稳定排序、详情、创建及唯一索引冲突映射 HTTP 409、编辑/禁用/重置密码/强制下线/受保护硬删均在事务提交后同步清理 Redis 且失败返 HTTP 503、禁止禁用/删除自身返 HTTP 409、事务排他行锁防禁用/删除最后一名启用态超管返 HTTP 409、非超管操作超管返 HTTP 403）与对外显式薄门面 `api/UserApi.php`（`findByIds(array $ids)` 去重短路单次批量查询）；编写 Pest 单元测试覆盖全部安全护栏、状态码唯一性与 `UserApi` 防 N+1 行为。
- [x] 3.2 实现 `AuthController`、`UserController`（严禁引用 `Db`/`Connection`/`UserTable`）与 `backend/app/module/system/routes.php`（直接通过 Webman 原生 `Route::setParams()` 挂载公开/仅登录/7 个权限码，并使用原生正则 `{id:[1-9]\d*}`），编写 Pest Feature 测试覆盖全部 11 条路由的 200/401/403/404/409/422/429/503、默认分页、`page_size > 100`/`< 1`/`page < 1`/非整数返 422、空列表、通配符筛选、稳定排序、响应脱敏（ISO 8601、布尔 `is_super_admin`、无 `password_hash`）及 `X-Request-Id` 响应头，并验证 `ArchitectureTest` 全量通过。
- [x] 3.3 更新 `.github/workflows/ci.yml` 的 `backend-gates` 新增 `redis:7-alpine` 服务容器与 `TEST_REDIS_*` 隔离配置，并在 `backend/tests/Integration/` 新增真实 MySQL + 真实 Redis 集成测试（仅操作测试前缀键并精准清理）：验证真实 Redis `ZSET` 续期与全量吊销、Lua 原子独立锁限流、Redis 不可用时 fail-closed 与吊销返 503 及恢复后 `session_version` 阻断旧令牌复活、真实双 MySQL 连接并发禁用/删除最后两名超管保护以及并发登录与改密防旧密码签发。

## 4. 前端认证壳层升级、模块装配边界与 shadcn/ui 原语扩展

- [x] 4.1 扩展 `frontend/src/common/http/{client.ts,authBridge.ts}` 支持 `skipUnauthorizedHandler` 并传递请求令牌快照给 `onUnauthorized(error, requestToken)`；扩展 `frontend/src/common/module/{types.ts,registry.ts}` 支持聚合同名冲突校验的 `publicRoutes` 与 `accountActions`（严守 ESLint 仅允许 `src/app/` 引用 `src/modules/index.ts`）。编写 Vitest 测试验证注册表聚合与重复 `module`/`publicRoute`/`accountAction` 冲突报错。
- [x] 4.2 升级 `frontend/src/common/auth/AuthProvider.tsx` 与 `frontend/src/app/providers/AppProviders.tsx`：显式区分测试预设会话与生产自动恢复（避免默认传 `null` 误跳过恢复）、实现 `status: 'hydrating' | 'authenticated' | 'unauthenticated' | 'error'` 与 `retryHydrate()`（网络/5xx 错误保留凭证、401 清理凭证）、引入 `sessionEpochRef` + `/me` `AbortController` + 退出/切号清 TanStack Query 缓存以拦截迟到旧 401 与旧 `/me` 响应，并通过显式 `mapBackendAuthUser()` 映射 `is_super_admin -> isSuperAdmin` 与字符串化 `id`；编写 Vitest 测试覆盖刷新恢复、5xx 保留凭证重试、401 清理、切号清缓存与迟到旧 401 忽略。
- [x] 4.3 升级 `frontend/src/common/auth/RouteGuard.tsx`（`hydrating` 渲染 `LoadingView`、`error` 渲染带重试与退出重登的错误态、未认证重定向 `/login?redirect=...` 且过滤外部域名/`//` 防开放重定向、无权渲染 `ForbiddenView`），更新 `frontend/src/app/router.tsx` 与 `frontend/src/app/layouts/AdminLayout.tsx` 挂载 `registry.publicRoutes` 并在顶栏消费 `registry.accountActions` 与 `logout()`；编写 Vitest 测试覆盖全部路由守卫状态、开放重定向防护与顶栏账号操作渲染。
- [x] 4.4 在 `frontend/src/components/ui/` 补齐纯展示无业务耦合的 shadcn/ui 原语组件（`input.tsx`、`label.tsx`、`dialog.tsx`、`table.tsx`、`select.tsx`、`textarea.tsx`、`alert.tsx`，兼容 Tailwind 语义明暗 Token；如需 Radix 依赖经 pnpm 更新锁文件），验证 `pnpm typecheck` 与 `pnpm lint` 零违规。

## 5. 前端 `system` 模块页面与交互测试

- [x] 5.1 建立 `frontend/src/modules/system/{types.ts,api/auth.ts,api/users.ts}`（严格 TS 类型、Zod Schema 对齐后端收口规则、登录接口显式设置 `skipUnauthorizedHandler: true`、列表接口透传 `AbortSignal`、显式映射 `is_super_admin -> isSuperAdmin`），并编写 `pages/LoginPage.tsx` 与 `components/ChangePasswordDialog.tsx`（防重提交、422/401/429/503 错误展示、安全 `redirect` 回跳、改密成功清会话并清查询缓存跳登录）；编写 Vitest + Testing Library 测试验证登录表单校验、错误回填、回跳、超管权限放行与防重提交。
- [x] 5.2 实现 `frontend/src/modules/system/pages/UsersPage.tsx` 及配套弹窗（`UserFormDialog.tsx`、`ResetPasswordDialog.tsx`、`ConfirmActionDialog.tsx`），实现筛选/状态过滤/白名单排序/分页（TanStack Query 透传 `AbortSignal` 保护竞态）、加载/空/错/无权态视图、`PermissionGuard` 按钮级权限显隐、422 字段回填、409/403/503 错误反馈与高危操作确认防重锁；在 `routes.tsx`、`index.ts`（导出 `publicRoutes`、`routes`、`menus`、`accountActions`、`permissions`）与 `frontend/src/modules/index.ts` 完成模块显式装配，并编写 Vitest + Testing Library 测试覆盖状态视图、按钮权限显隐、竞态与防重交互。

## 6. 范围匹配门禁验收

- [x] 6.1 执行 OpenSpec 严格校验：`openspec validate system-auth-users --strict` 与 `openspec validate --all --strict` 确认零错误零警告。
- [x] 6.2 执行后端全量验收门禁：运行 `composer cs-fix`（仅本地整理）后执行 `composer cs-check`、`composer analyse`、`composer test` 及连接真实 MySQL + Redis 的 `composer test:integration`（验证全部用例通过且测试前缀键已清理）。
- [x] 6.3 执行前端全量验收门禁：运行 `pnpm typecheck`、`pnpm lint`（确认 `app -> src/modules/index.ts` 与 `common` 边界零违规、无 `any`）、`pnpm test`、`pnpm build` 确认全部通过。
