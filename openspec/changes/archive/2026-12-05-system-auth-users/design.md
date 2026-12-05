# Design

## Context

本变更落地 `bird-admin` 的首个核心业务模块 `system`（第一阶段：管理员认证会话与管理员账号管理），动机与范围参见 `proposal.md`，外部可观察行为契约参见 `specs/system/auth-session/spec.md`、`specs/system/user-management/spec.md`、`specs/frontend/admin-shell/spec.md` 与 `specs/quality/ci-gates/spec.md`。

当前代码基座已具备可直接复用的基础设施与硬约束：
- 后端：`ModuleRegistry` 启动期清单与 DAG 校验、`EventBus` 同步事件派发（异常默认向上传播）、`TransactionManager`（同连接事务 + `afterCommit` 钩子）、`BaseTable`（静态无状态 Query Builder + 白名单写/排 + 1..100 分页 422 兜底）、`RouteMeta`、`AuthMiddleware`、`PermissionMiddleware`、`AuthContext`、`JsonSerializer`（当前对 `string` 原样返回，不转换 DB `DATETIME` 字符串）与 `SensitiveDataProcessor`。
- 前端：`createHttpClient`、`AuthProvider`、`RouteGuard`、`PermissionGuard`、`ModuleRegistry`、`applyValidationErrors`、`useSubmitLock`、`StateViews` 与 5 个基础 shadcn/ui 原语；`frontend/eslint.config.js` 严格限定 `src/app/` 仅可引用 `src/modules/index.ts`（`module-registry`），不可直接引用具体模块出口（`src/modules/*/index.ts`）；`AppProviders` 当前默认显式传入 `initialToken = null`、`initialUser = null`。
- CI：`.github/workflows/ci.yml` 的 `backend-gates` 当前仅配置 `mysql:8.0` 服务容器，尚未提供真实 Redis 容器。
- 工程约束：显式编程禁魔术方法代理（`__callStatic`/`__call`/`__get`/`__set`）与动态字符串派发、禁 `readonly`、禁 ORM、禁业务层滥用闭包、Workerman 常驻内存零请求级静态态、后端 `common` 禁引 `module`、前端 `src/common/` 禁引 `src/modules/`。

## Goals / Non-Goals

**Goals:**
- 在 `backend/app/module/system/` 内按显式三层架构落地强一致认证会话（Redis 双层键 + `ZSET` 索引 + 数据库 `session_version`）、原子独立锁限流、管理员 CRUD 与 `UserApi` 批量查询薄门面。
- 通过 `sys_user.dept_id` 预留、Redis `token` 与 `ctx` 缓存解耦及非阻断认证领域事件契约，为 Change 2（部门/角色/菜单/5 档数据权限）和 Change 3（`ops` 运维监控与登录/操作日志）预留零返工扩展点。
- 在严守 ESLint 依赖策略（`app` 仅导入 `src/modules/index.ts`）的前提下，通过模块注册表聚合 `publicRoutes` 与 `accountActions`，补全前端会话恢复/重试/世代竞态防护、字段显式映射、shadcn/ui 原语与管理员管理页。
- 在 CI 补齐真实 `redis:7-alpine` 服务容器，落地真实 MySQL + Redis 并发与故障集成测试。

**Non-Goals:**
- 不实现部门树、角色、菜单表与数据范围过滤（归 Change 2 `system-rbac-org`）。
- 不实现登录日志/操作日志落库表与日志查询页面（归 Change 3 `ops` 运维模块）。
- 不引入软删除 `deleted_at`、`sys_user.created_by` 字段、JWT 签发、Repository 中间层、强制 DTO 样板类或任何魔术转发代理。

## Decisions

### 1. 后端 `system` 模块结构、显式三层与依赖边界

- **模块清单**（`backend/app/module/system/module.php`）：
  - `name`: `'system'`，`layer`: `'core'`，`requires`: `[]`，`routes`: `__DIR__ . '/routes.php'`，`listeners`: `[]`。
  - `permissions`: `system:user:list`、`system:user:view`、`system:user:create`、`system:user:update`、`system:user:reset-password`、`system:user:kick`、`system:user:delete`。
- **目录与职责边界**：
  - `enum/UserStatus.php`：backed `enum UserStatus: int`（`DISABLED = 0`、`ENABLED = 1`）。
  - `table/UserTable.php`（`extends BaseTable`）：纯静态无状态表类，零 `static` 属性；集中声明 `TABLE = 'sys_user'`、`PK = 'id'`、列常量、`DEFAULT_COLUMNS`（显式脱敏列，永不包含 `password_hash`）、`AUTH_COLUMNS`（仅登录验证显式传列拉取 `password_hash` 与 `session_version`）、`SUMMARY_COLUMNS`（`id`/`username`/`nickname`/`status`/`dept_id`）、`WRITABLE_COLUMNS`（严禁包含 `id`、`is_super_admin`、`session_version`，防止创建/编辑误改或越权提权）、`SORTABLE_COLUMNS`（`['id', 'username', 'status', 'last_login_at', 'created_at']`）。提供显式静态受控方法（如 `incrementSessionVersion(int $id)`、`updateLoginIfVersionMatches(int $id, int $expectedVersion, string $loginAt, string $ip)`、`normalizeRow(array $row)`、`escapeLike(string $keyword)`），所有写操作仍严格在 `BaseTable` / `UserTable` 内部收敛，业务层绝不直接触碰原始 Builder 写入。
  - `validator/`（`LoginValidator`、`ChangePasswordValidator`、`UserListValidator`、`UserValidator`（原生 `$rules` + `create`/`update` 场景）、`ResetPasswordValidator`）：继承 `BaseValidator`，直接复用 `webman/validation` 规则与场景，严格执行收口后的字段规则：
    - `username`：`^[A-Za-z0-9_-]{3,64}$`，校验通过后统一 `strtolower(trim($username))`（与 MySQL `utf8mb4_unicode_ci` 唯一索引完全对齐）。
    - `UserValidator`（`create` 场景）：`username`（必填）、`password`（必填、8..64）、`nickname`（必填、1..64）、`email`（可选可 `null`，非 `null` 时拒绝空串 `""` 且须合法邮箱 <=128）、`phone`（可选可 `null`，非 `null` 时拒绝空串 `""` 且匹配 `^[0-9+\-\s]{6,32}$`）、`remark`（可选字符串 <=255，默认 `""`）、`status`（可选默认 `1`，允许 `0`/`1`）。
    - `UserValidator`（`update` 场景）：`nickname`（必填、1..64）、`status`（必填、`0`/`1`）、`email`/`phone`/`remark` 同创建规则（不修改 `username`、`password_hash`、`is_super_admin`、`session_version`）。
    - `ResetPasswordValidator`：`new_password`（必填、8..64）与 `new_password_confirmation`（必填、与 `new_password` 一致）。
    - `UserListValidator`：沿用 `PaginationValidator`（默认 `1`/`20`，上限 `100`，越界或非整数返 `422`）+ 白名单 `sort_by`/`sort_dir` + 可选 `username`/`nickname`/`status`（`0`/`1`）。
  - `service/`：
    - `AuthService`、`UserService`、`RedisSessionStore`、`LoginRateLimiter`、`RedisTokenAuthenticator`（`implements AuthenticatorInterface`）；Redis 操作直接复用 Webman 原生 `support\Redis::connection()`（`Illuminate\Redis\Connections\Connection`），不新增多余客户端抽象接口，集成测试直接注入原生 `PhpRedisConnection` 配合隔离键前缀与独立 DB。
  - `controller/`（`AuthController`、`UserController`）：仅提取 `support\Request` 入参、调用独立校验器、调用无状态 `Service`（显式构造函数注入或 `support\Container::get(XxxService::class)`）、返回 `JsonResponder::success(...)`；严禁引用 `Db`/`Connection`/`UserTable`。
  - `api/UserApi.php`：显式薄门面，提供具名 `findByIds(array $ids): array` 直接委托 `UserService::findSummariesByIds($ids)`，严禁 `__callStatic` 魔术转发。
  - `event/`（`AdminLoginSucceededEvent`、`AdminLoginFailedEvent`、`AdminLoggedOutEvent`）：显式类，普通 `private` 属性 + getter，不使用 `readonly`。
- **容器装配**（`backend/config/dependence.php`）：在应用配置层将 `AuthenticatorInterface::class` 绑定至 `RedisTokenAuthenticator`，保持 `app/common/` 对 `app/module/` 零反向依赖。

### 2. 数据库表结构、持久化会话版本、并发控制与时间格式化

- **Phinx 迁移**（`backend/database/migrations/*_create_sys_user_table.php`）：

| 字段名 | 类型 | 约束与说明 |
| --- | --- | --- |
| `id` | `BIGINT UNSIGNED` | 主键自增 |
| `username` | `VARCHAR(64)` | `NOT NULL`，唯一索引 `uk_sys_user_username`（统一小写入库） |
| `password_hash` | `VARCHAR(255)` | `NOT NULL`，`password_hash(..., PASSWORD_DEFAULT)` |
| `nickname` | `VARCHAR(64)` | `NOT NULL DEFAULT ''` |
| `email` | `VARCHAR(128)` | `NULL DEFAULT NULL` |
| `phone` | `VARCHAR(32)` | `NULL DEFAULT NULL` |
| `dept_id` | `BIGINT UNSIGNED` | `NULL DEFAULT NULL`，索引 `idx_sys_user_dept_id`（为 Change 2 预留） |
| `status` | `TINYINT UNSIGNED` | `NOT NULL DEFAULT 1`，索引 `idx_sys_user_status`（`1` 启用 / `0` 禁用） |
| `is_super_admin` | `TINYINT(1)` | `NOT NULL DEFAULT 0` |
| `session_version` | `INT UNSIGNED` | `NOT NULL DEFAULT 1`（改密/重置/禁用/强退原子递增，鉴权强核对） |
| `remark` | `VARCHAR(255)` | `NOT NULL DEFAULT ''` |
| `last_login_at` | `DATETIME` | `NULL DEFAULT NULL` |
| `last_login_ip` | `VARCHAR(45)` | `NULL DEFAULT NULL`（兼容 IPv6） |
| `created_at` | `DATETIME` | `NOT NULL` |
| `updated_at` | `DATETIME` | `NOT NULL` |

- **并发控制与防竞态策略**：
  1. **用户名唯一性并发竞争**：服务层查重 + 数据库唯一索引 `uk_sys_user_username` 兜底，捕获唯一约束 `QueryException`（SQLSTATE `23000` / MySQL 错误码 `1062`）统一映射 `ConflictException`（HTTP `409`）。
  2. **登录并发竞态与同秒同 IP 登录一致性**：生产 PDO 启用 `\Pdo\Mysql::ATTR_FOUND_ROWS => true` 并在 `TransactionManager::run()` 内通过 `UserTable::findByIdForUpdate()` 行锁核对 `status = 1`、`session_version` 与已验证 `password_hash` 后更新登录元信息（`updateLoginIfVersionMatches()` 亦带匹配行复核防未开 FOUND_ROWS 误判）；令牌签发前后再次读取数据库权威状态与 `session_version` 双复核，若签发窗口内发生并发改密/禁用/强退/删除，立即撤销新签令牌、绝不回写旧版本 `ctx` 并返回 HTTP `401`。
  3. **个人改密与并发管理员密码重置防护**：将旧密码核验与更新放进同一事务，经 `UserTable::findByIdForUpdate()` 排他行锁并通过 `UserTable::updatePasswordIfMatched()` 按 `id + status=1 + session_version + password_hash` 条件原子递增版本号；并发重置/禁用/删除导致条件命中 0 行时直接拒签返回 HTTP `401` 并回滚，绝不覆盖新密码。
  4. **超管启用/禁用/删除并发防失锁**：对任意超级管理员执行启用、禁用或删除（无论未锁快照是否为禁用态），均在 `TransactionManager::run()` 事务内按固定主键升序调用 `UserTable::lockAllSuperAdminsForUpdate()`（`WHERE is_super_admin = 1 ORDER BY id ASC FOR UPDATE`）统一锁顺序防死锁，并在排他锁结果内重新判定目标最新状态与启用态超管总数；触发自身保护或最后超管保护统一抛出 `ConflictException`（HTTP `409`）；非超管操作超管统一抛出 `ForbiddenException`（HTTP `403`）。
- **数据库 `DATETIME` 转 ISO 8601 与统一响应模型**：
  - 既有 `JsonSerializer::normalize()` 对 `string` 原样返回，因此新增显式静态方法 `JsonSerializer::formatDateTime(mixed $value): ?string`（对 `DateTimeInterface` 转 `Asia/Shanghai` `ATOM`；对 MySQL `Y-m-d H:i:s` 字符串按 `Asia/Shanghai` 解析后输出 `DateTimeInterface::ATOM`；`null` 原样返回 `null`）。
  - `UserTable::normalizeRow()` 显式调用 `JsonSerializer::formatDateTime()` 转换 `last_login_at`/`created_at`/`updated_at`，显式转换 `is_super_admin` 为 `bool`、`status` 为 `int`、`dept_id` 为 `int|null`，移除 `password_hash` 与 `session_version`。
  - 统一 `POST /api/v1/auth/login` 的 `data.user` 与 `GET /api/v1/auth/me` 的 `data` 为同一结构（含 `id`、`username`、`nickname`、`email`、`phone`、`dept_id`、`status`、`is_super_admin: bool`、`permissions: list<string>`、`last_login_at`）。
- **幂等超级管理员 Seed**（`backend/database/seeds/SuperAdminSeeder.php`）：
  - 读取环境变量 `ADMIN_INIT_USERNAME`（默认 `'admin'`，规范化小写并校验用户名格式）与 `ADMIN_INIT_PASSWORD`（必填且 >= 8 位，缺失或过短直接抛异常中止）。
  - 查询同名记录：不存在则插入启用态超管（`is_super_admin = 1`、`status = 1`、`session_version = 1`、`dept_id = null`）；已存在且 `is_super_admin === 1 && status === 1` 则幂等跳过；已存在但 `is_super_admin !== 1 || status !== 1` 则显式抛出异常中止（避免静默跳过导致系统无可用超管，也不隐式提权普通账号）。

### 3. Redis 键结构（`ZSET` 索引）、强一致吊销语义与原子独立锁限流

```text
Authorization: Bearer <64-hex random token>
                 |
                 v  $hash = hash('sha256', $plainToken)
+-----------------------------------------------------------------------------+
| {prefix}auth:token:{hash}       JSON {user_id, session_version, issued_at,  |
|                                       ip, ua}                               |
|                                 TTL = 86400s (剩余 < 43200s 滑动续期)        |
+-----------------------------------------------------------------------------+
| {prefix}auth:user_tokens:{uid}  ZSET (member = hash, score = expireAt)      |
|                                 签发/续期/登出同步 ZADD/ZREM +              |
|                                 ZREMRANGEBYSCORE -inf now + EXPIRE(ttl+60)  |
+-----------------------------------------------------------------------------+
| {prefix}auth:ctx:{uid}          JSON {status, is_super_admin,               |
|                                       session_version, dept_id,             |
|                                       permissions, data_scope}              |
|                                 TTL = 900s (任何账号变更提交后同步删除)      |
+-----------------------------------------------------------------------------+
| {prefix}auth:login_fail:{key}   Int 计数窗口 (TTL = 900s, Lua 原子 INCR)     |
| {prefix}auth:login_lock:{key}   "1" 独立锁定期 (第5次失败起 EX 900s)         |
|                                 key = sha256(strtolower(user) . '|' . ip)   |
+-----------------------------------------------------------------------------+
```

- **同步吊销与 Redis 故障语义（替代原 `afterCommit` 吞错方案）**：
  - 凡涉及立即吊销会话的写操作（改密、禁用、重置密码、强制下线、硬删除），先在 `TransactionManager::run()` 内提交数据库变更（递增 `session_version` 或删除记录），随后在**请求返回前同步执行** Redis 全量清理（`ZRANGE` 取出全部 token hash -> 批量 `DEL` token 键 + `DEL` `user_tokens:{uid}` + `DEL` `ctx:{uid}`）。
  - 成功清理后才返回 HTTP `200`；若 Redis 清理抛错，记录含 `X-Request-Id` 的结构化错误日志并抛出 `ServiceUnavailableException`（HTTP `503` / `50300`），绝不静默返回 `200`。每次鉴权均以数据库主键点查 `UserTable::findForAuthContext()` 作为 `status` 与 `session_version` 的唯一权威依据，`ctx:{uid}` 仅在版本与状态严格匹配时复用权限集合缓存；因此即便 Redis 故障导致旧 `ctx` 与旧令牌留存，恢复后的首次鉴权即刻以数据库最新版本号拒绝旧令牌返回 HTTP `401`。
  - 注：若为普通资料编辑（不禁用、不改密）仅需失效 `ctx:{uid}`，同样在 DB 提交后同步删除 `ctx:{uid}`。
- **`ZSET` 活跃索引一致性**：
  - 每次签发令牌与滑动续期（剩余 TTL < 12h 刷新至 24h）均同步执行 `ZADD {prefix}auth:user_tokens:{uid} <now + ttl> <hash>`、`ZREMRANGEBYSCORE ... -inf <now>`、`EXPIRE ... <ttl + 60>`，彻底消除原 Set 方案“索引提前过期漏吊销”与“过期成员无限堆积”两大缺陷。
- **原子独立锁限流与框架原生安全 IP 获取**：
  - 失败记录通过单条 Redis Lua 脚本原子执行：`count = INCR(failKey); if count == 1 then EXPIRE(failKey, 900) end; if count >= 5 then SET(lockKey, '1', 'EX', 900); DEL(failKey) end; return count`。确保计数窗口 15 分钟与第 5 次失败起完整锁定 15 分钟严格分离，且进程崩溃不会产生永不过期键。登录前先 `EXISTS(lockKey)`，命中直接抛 `TooManyRequestsException`（HTTP `429`）；登录成功时同步删除 `failKey` 与 `lockKey`。
  - 直接复用 Webman 原生 `$request->getRealIp(true)`（`safeMode = true`）：框架已内置私网/保留段判定，公网直连自动忽略伪造 `X-Forwarded-For` 直接返回 `getRemoteIp()`，内网反代转发时读取代理头，避免在应用层重复造轮子过度封装。
- **常驻内存与凭证安全**：
  - 令牌使用 `bin2hex(random_bytes(32))`，Redis 与日志仅存储 `sha256` 哈希；`AuthContext` 仅在当前请求 `Webman\Context` 中持有 `?string $tokenHash`；所有 Service / Store / RateLimiter 均无请求级可变属性。

### 4. 路由表、异常扩展与认证事件非阻断隔离

- **显式路由注册**（`backend/app/module/system/routes.php`，直接复用 Webman 原生 `Route::setParams()` 声明鉴权参数，单资源路径使用原生 FastRoute 正则 `{id:[1-9]\d*}`）：
  - `POST /api/v1/auth/login`（`setParams(['public' => true])`）
  - `POST /api/v1/auth/logout`、`GET /api/v1/auth/me`、`PUT /api/v1/auth/password`（`setParams(['auth_only' => true])`）
  - `GET /api/v1/system/users`（`system:user:list`）、`GET /api/v1/system/users/{id:[1-9]\d*}`（`system:user:view`）、`POST /api/v1/system/users`（`system:user:create`）、`PUT /api/v1/system/users/{id:[1-9]\d*}`（`system:user:update`）、`PUT /api/v1/system/users/{id:[1-9]\d*}/password`（`system:user:reset-password`）、`POST /api/v1/system/users/{id:[1-9]\d*}/kick`（`system:user:kick`）、`DELETE /api/v1/system/users/{id:[1-9]\d*}`（`system:user:delete`）
- **基座异常补充**（`backend/app/common/exception/`）：
  - `ConflictException`（HTTP `409`, `code = 40900`）
  - `TooManyRequestsException`（HTTP `429`, `code = 42900`）
  - `ServiceUnavailableException`（HTTP `503`, `code = 50300`）
- **认证事件非阻断隔离**：
  - `AdminLoginSucceededEvent` 仅在登录数据库事务提交、令牌签发及签发后版本复核全部通过后，通过 `AuthService::dispatchNonBlockingEvent()` 派发（确保提交后才触发且并发拒签路径绝不产生冗余成功事件）。
  - `AdminLoginFailedEvent` 与 `AdminLoggedOutEvent` 同样在 `AuthService::dispatchNonBlockingEvent()` 中使用显式 `try / catch (Throwable $e)` 包裹 `EventBus::instance()->dispatch($event)`，捕获任何监听器异常并经 `support\Log::error(...)` 记录 `request_id`、`event` 与异常摘要，绝不把预期的 `200` / `401` / `429` 改写为 `500`。

### 5. 前端模块装配边界（对齐 ESLint）、会话世代隔离与字段映射

- **模块注册表聚合 `publicRoutes` 与 `accountActions`（严守 ESLint 边界）**：
  - `frontend/eslint.config.js` 仅允许 `src/app/` 引用 `src/modules/index.ts`（`module-registry`），禁止直接导入 `src/modules/system/index.ts`。
  - 在 `frontend/src/common/module/types.ts` 中，`ModuleDefinition` 新增可选字段：
    - `publicRoutes?: readonly AppRouteDefinition[]`（独立于 `AdminLayout` 的全屏路由，如 `/login`）
    - `accountActions?: readonly AccountActionDefinition[]`（`{ key: string; label: string; order?: number; renderDialog: (props: { open: boolean; onOpenChange: (open: boolean) => void }) => ReactNode }`）
  - `createModuleRegistry()` 聚合 `publicRoutes` 与 `accountActions`（检查重复模块名、重复公开路径及重复 `accountAction.key`），暴露于 `registry.publicRoutes` 与 `registry.accountActions`。
  - `frontend/src/modules/system/index.ts` 注册 `/login` 公开路由与 `system-change-password` 账号操作（渲染 `ChangePasswordDialog`）；`frontend/src/modules/index.ts` 汇总导出给 `src/app/`；`AdminLayout` 仅消费 `registry.accountActions` 与 `useAuth().logout()`，完全符合 ESLint 边界，零业务硬编码。
- **前端会话生命周期、失败重试、世代竞态与测试兼容**：
  - `frontend/src/common/http/client.ts`：
    - `RequestOptions` 增加 `skipUnauthorizedHandler?: boolean`（登录接口传 `true`），且 `authBridge` 传递请求发起时的令牌快照给 `onUnauthorized(error, requestToken)`，用于对比会话世代防止迟到旧请求 401 误清当前新会话。
  - `frontend/src/common/auth/AuthProvider.tsx`：
    - `AuthUser` 与显式映射函数 `mapBackendAuthUser(raw)` 保持统一：`id: String(raw.id)`、`username`、`nickname`、`email`、`phone`、`deptId`、`status`、`isSuperAdmin: Boolean(raw.is_super_admin)`、`permissions: raw.permissions`、`lastLoginAt`，彻底防止 `is_super_admin` 漏映射导致超管被前端拦截。
    - 显式状态机：`status: 'hydrating' | 'authenticated' | 'unauthenticated' | 'error'`，提供 `hydrateError`、`retryHydrate()`、`setSession(token, user)`、`logout()`、`clearSession()`。
    - 区分测试预设会话与生产自动恢复：`AppProviders` 不再默认向下传 `initialToken = null, initialUser = null`；新增可选 `initialSession?: { token: string; user: AuthUser } | null` 与 `disableAutoHydrate?: boolean`（同时保留对旧测试属性 `initialToken`/`initialUser` 的兼容：仅当调用方显式传入非空 `initialToken`+`initialUser` 或 `disableAutoHydrate: true` 时跳过本地读取恢复；生产默认从 `localStorage` 读取 `bird_admin_token` 并自动调用 `GET /api/v1/auth/me`）。
    - `/api/v1/auth/me` 错误分流：收到 `ApiAuthError`（401）立即清理本地令牌切换 `unauthenticated`；收到网络异常或 HTTP 5xx 时**保留本地令牌**，切至 `status: 'error'` 并由 `RouteGuard` 渲染带「重试」和「退出重新登录」按钮的标准错误视图。
    - 会话世代与缓存清理：维护 `sessionEpochRef` 与 `/me` `AbortController`；在 `setSession`、`logout`、`clearSession` 时递增 `sessionEpochRef.current`、中止在途 `/me`、执行 `queryClient.cancelQueries()` 与 `queryClient.clear()`（通过传入或回调注入 `onSessionChange` 清理，保持 `AuthProvider` 显式无黑盒）；迟到的旧 `/me` 响应与携带过期令牌快照的旧 401 全部按 epoch/token 比对丢弃。
  - `frontend/src/common/auth/RouteGuard.tsx`：
    - `hydrating` -> `LoadingView`；`error` -> 带 `retryHydrate` 与 `clearSession` 的 `ErrorView`；`unauthenticated` -> `<Navigate to={buildSafeLoginRedirect(location)} replace />`（仅允许以单个 `/` 开头且非 `//` 的站内相对路径）；已登录无权 -> `ForbiddenView`。
- **shadcn/ui 原语与 `system` 页面结构**：
  - `frontend/src/components/ui/` 新增纯展示、基于 Tailwind 语义 Token（明暗兼容）原语：`input.tsx`、`label.tsx`、`dialog.tsx`、`table.tsx`、`select.tsx`、`textarea.tsx`、`alert.tsx`。
  - `frontend/src/modules/system/{api/{auth.ts,users.ts},components/{ChangePasswordDialog.tsx,UserFormDialog.tsx,ResetPasswordDialog.tsx,ConfirmActionDialog.tsx},pages/{LoginPage.tsx,UsersPage.tsx},types.ts,routes.tsx,index.ts}`：服务端分页列表由 TanStack Query 透传 `AbortSignal` 防竞态，表单采用 `react-hook-form` + `zod`（与后端规则对齐）+ `applyValidationErrors` 回填 422；所有写弹窗将 `useSubmitLock` 提升至外层不随子表单卸载丢失，并通过 `Dialog` 的 `preventClose` 在提交期间统一拦截 ESC、遮罩与右上角关闭按钮防重复提交。

### 6. CI 真实 Redis 服务与并发集成验证设计

- 在 `.github/workflows/ci.yml` 的 `backend-gates` 新增 `redis:7-alpine` 服务容器（健康检查 `redis-cli ping`），向 `composer test:integration` 注入 `TEST_REDIS_ENABLED=1`、`TEST_REDIS_HOST=127.0.0.1`、`TEST_REDIS_PORT=6379`、`TEST_REDIS_DATABASE=15` 与唯一前缀 `TEST_REDIS_PREFIX=bird_test_<pid>:`。
- 集成测试结束时按测试前缀 `SCAN + DEL` 精准清理，绝不使用 `FLUSHALL`/`FLUSHDB` 影响其他库。
- 覆盖真实基础设施场景：真实 Redis `ZSET` 滑动续期 + 过期成员清理 + 全量吊销、真实 Lua 原子限流与独立锁定期、Redis 连接故障时 fail-closed 与吊销返 503 及恢复后 `session_version` 阻断旧 Token、以及真实双 MySQL 连接并发测试（保护最后一名启用态超管、登录与并发改密条件更新防签发）。

## Risks / Trade-offs

- **[Redis 短暂故障导致改密/禁用等写操作返回 HTTP 503 但 DB 已提交]** -> 相比静默返回 HTTP 200 掩盖会话未吊销的安全漏洞，明确返回 HTTP 503 并记录 `X-Request-Id` 是更诚实的强安全契约；同时因 DB `session_version` 已更新、Redis 故障期鉴权 fail-closed、恢复后重调幂等 `POST /kick` 或等待缓存失效均保证旧令牌永久无法复活。
- **[`ZSET` 清理在高并发单账号场景下的写放大]** -> 管理后台单管理员并发在线设备数量极少（通常 1~10 个），`ZADD` + `ZREMRANGEBYSCORE` 复杂度为 $O(\log N)$ 且常驻内存可控；仅在剩余 TTL 不足 12 小时时触发续期写，绝大多数读请求无写入开销。
- **[Change 1 尚无角色/菜单表，普通管理员权限默认为空]** -> 超级管理员（`is_super_admin = true`）可完整验证全部端到端功能；非超管 403 与超管保护护栏通过 Feature/Integration 测试显式注入权限集合充分验证；Change 2 接入角色菜单表后直接在 `ctx` 装配处填充 `permissions` 与 `data_scope` 即可无缝承接。
- **[反代转发头覆写规范]** -> 生产环境经 Nginx/内网反代接入时，由反向代理覆写 `X-Real-IP` / `X-Forwarded-For`（如 `proxy_set_header X-Forwarded-For $remote_addr;`），配合 Webman 原生 `Request::getRealIp(true)` 保证客户端 IP 真实可信。

## Migration Plan

1. **前置配置**：在 `.env` 配置非空且 >= 8 位的 `ADMIN_INIT_PASSWORD`（可选 `ADMIN_INIT_USERNAME`，默认 `admin`）与 Redis 连接参数。
2. **数据库迁移与超管初始化**：
   - 执行 `vendor/bin/phinx migrate` 创建 `sys_user` 表（含 `session_version` 与唯一索引）。
   - 执行 `vendor/bin/phinx seed:run -s SuperAdminSeeder` 幂等创建首个启用态超级管理员（若同名账号存在但非启用态超管将报错中止，人工排查后再执行）。
3. **重载与上线验收**：重载/重启 Webman Worker（`php start.php reload` 或平滑重启进程）加载新 `dependence.php` 与模块路由；验证 `GET /api/v1/health`、`POST /api/v1/auth/login`、`GET /api/v1/auth/me` 及未携带 Token 访问 `/api/v1/system/users` 返回 401。
4. **回滚策略**：
   - **代码与运行态回滚**：将 `backend/config/dependence.php` 恢复绑定 `DenyAllAuthenticator`，取消 `frontend/src/modules/index.ts` 对 `systemModule` 的挂载；如需将新增模块目录移出工作树，按仓库文件系统安全规范将 `backend/app/module/system` 与 `frontend/src/modules/system` 移动至同卷唯一隔离目录（如 `temp/quarantine-rollback-<timestamp>/`），严禁执行永久递归删除；随后执行 Webman Worker 重载/重启（`php start.php reload` 或重启服务）确保常驻内存释放旧容器与路由。
   - **缓存与数据保留策略**：按 `bird:auth:*` 前缀 `SCAN + DEL` 清理认证 Redis 键（严禁 `FLUSHALL`）。默认**保留 `sys_user` 表及已有管理员数据**防止误删生产数据；仅在明确需要清理表结构且已完成数据库备份的前提下，指定目标迁移版本执行 `vendor/bin/phinx rollback -t <previous_target_version>`。
