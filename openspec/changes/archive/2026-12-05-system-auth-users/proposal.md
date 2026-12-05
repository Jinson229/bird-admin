# Proposal

## Why

当前 `bird-admin` 已完成前后端模块化运行基座与 CI 质量门禁，但业务模块目录与数据库迁移仍为空白，认证中间件默认绑定全拒绝的 `DenyAllAuthenticator`，前端壳层也尚未具备真实登录会话、持久化恢复与首个可操作管理页面。需要作为后台基础功能三阶段演进的第一阶段（Change 1），率先落地 `system` 核心模块的「管理员认证与有状态会话」及「管理员账号管理」纵向闭环，打通真实登录、鉴权、强一致会话吊销与管理端 CRUD 链路，并为后续第二阶段（部门树、角色、菜单与 5 档数据权限）和第三阶段（`ops` 运维监控模块：登录日志、操作日志等）预留清晰、零返工的扩展契约。

## What Changes

- **后端首个核心模块 `system`（`backend/app/module/system/`，`layer: core`）**：
  - 新增 Phinx 数据库迁移创建 `sys_user` 表（含 `id`、`username`、`password_hash`、`nickname`、`email`、`phone`、`dept_id`（`NULL`，为第二阶段部门树预留）、`status`、`is_super_admin`、`session_version`（持久化会话版本，用于防旧令牌复活与并发登录竞态）、`remark`、`last_login_at`、`last_login_ip`、`created_at`、`updated_at`；不包含 `created_by` 与隐式 `deleted_at`），并新增幂等 Phinx Seed，从环境变量读取配置初始化首个超级管理员（未配置密码、密码过弱或同名账号存在但非启用态超管时显式报错中止）。
  - **BREAKING（认证行为从占位拒绝切换为真实校验）**：实现基于 Redis 有状态 Bearer Token 的认证器，在 `backend/config/dependence.php` 中替换默认的 `DenyAllAuthenticator`。采用双层 Redis 键结构（`sha256` 哈希会话键 + `ZSET` 活跃会话过期索引 + 权限上下文缓存键），结合数据库 `session_version` 核对，支持同账号多端登录、24 小时滑动续期（同步刷新索引并清理过期成员）、禁用/改密/重置密码/强制下线/删除即时同步吊销（Redis 异常时返回 HTTP `503` 而非静默成功），以及采用独立锁定键与 Lua 原子脚本的 `username + IP`（直接复用 Webman 原生 `Request::getRealIp(true)` 安全模式）登录防暴力破解限流。
  - 新增认证接口：`POST /api/v1/auth/login`（显式公开）、`POST /api/v1/auth/logout`（仅需登录）、`GET /api/v1/auth/me`（仅需登录）、`PUT /api/v1/auth/password`（仅需登录，改密递增 `session_version` 并全量吊销会话）。统一 `login.data.user` 与 `/me` 字段契约，并显式将数据库 `DATETIME` 字符串格式化为带 `+08:00` 的 ISO 8601。
  - 新增管理员管理接口与对应权限码（`system:user:*`）：分页列表、详情、创建、编辑、重置密码、强制下线、受保护硬删除；统一采用「启用/禁用状态 + 受保护硬删除」策略，并落实安全护栏（禁止禁用或删除自身返回 HTTP `409`、事务行锁禁止禁用或删除最后一名启用态超级管理员返回 HTTP `409`、非超管禁止操作超管账号返回 HTTP `403`）。
  - 在 `app/module/system/event/` 预留并派发显式认证事件（`AdminLoginSucceededEvent`、`AdminLoginFailedEvent`、`AdminLoggedOutEvent`），落实非阻断异常隔离（监听器故障仅记结构化日志，不改变认证接口 200/401/429 结果），供第三阶段 `ops` 运维模块无侵入订阅。
  - 在 `app/module/system/api/` 提供显式薄门面 `UserApi`（含 `findByIds(array $ids)` 批量查询），供后续 `ops` 及业务模块按 `requires` 契约防 N+1 读取管理员基础信息。
- **后端基座小幅增强（`backend/app/common/`）与 CI 真实 Redis 服务**：
  - 补充语义化 HTTP 异常类：`ConflictException`（HTTP `409`）、`TooManyRequestsException`（HTTP `429`）与 `ServiceUnavailableException`（HTTP `503`），沿用统一 `{ code, msg, data }` 信封与 `X-Request-Id` 响应头。
  - 在 `AuthContext` 补充当前请求级会话令牌哈希标识以支持精准单端登出；在 `JsonSerializer` 补充显式数据库 `DATETIME` 字符串转 ISO 8601 辅助方法。
  - 在 `.github/workflows/ci.yml` 的 `backend-gates` 新增 `redis:7-alpine` 服务容器与隔离测试键空间，落地真实 MySQL + 真实 Redis 与双连接并发集成验收。
- **前端认证壳层升级与 `system` 模块页面（`frontend/src/common/`、`frontend/src/app/`、`frontend/src/components/ui/`、`frontend/src/modules/system/`）**：
  - 升级 `AuthProvider` 增加 `hydrating` 与 `error` 恢复态、会话世代竞态防护（`sessionEpoch` + `/me` 取消 + 退出/切号清 TanStack Query 缓存 + 忽略旧会话迟到 401/响应）、`localStorage` Token 持久化与显式 `is_super_admin -> isSuperAdmin` 映射；明确区分测试预设会话与生产自动恢复，避免 `AppProviders` 默认传参误跳过恢复。
  - 升级 `RouteGuard` 在恢复中展示加载态、网络/5xx 错误展示可重试错误态且保留凭证、未登录重定向 `/login?redirect=...`（防开放重定向）、已登录无权展示 `403`；扩展 `ModuleDefinition` 与 `ModuleRegistry` 支持 `publicRoutes` 与 `accountActions`（顶栏账号操作由 `src/modules/index.ts` 统一聚合注入 `AdminLayout`，严守 `app` 仅导入 `module-registry` 的 ESLint 边界）。
  - 在 `src/components/ui/` 补齐无业务耦合的 shadcn/ui 原语组件，新增前端 `system` 模块交付登录页、修改个人密码弹窗以及管理员账号管理页。

## Capabilities

### New Capabilities
- `system/auth-session`: 管理员认证与有状态会话管理，覆盖账号密码登录、独立锁定键原子限流与客户端 IP 安全获取、Redis 双层会话（含 `ZSET` 过期索引）与 `session_version` 持久化校验、多端登录与滑动续期、登出、当前会话查询 `/me`、修改个人密码全量吊销、Redis 吊销故障语义以及非阻断认证领域事件契约。
- `system/user-management`: 管理员账号全生命周期管理，覆盖 `sys_user` 表结构与幂等超管初始化（含非超管同名冲突拦截）、分页查询与转义通配符筛选/白名单稳定排序、创建/编辑/启用禁用/重置密码/强制下线/受保护硬删、自身与超管安全护栏、跨模块批量查询门面 `UserApi` 及前端管理员管理交互。

### Modified Capabilities
- `frontend/admin-shell`: 扩展前端壳层模块注册表（`publicRoutes` 与 `accountActions` 聚合）、认证会话生命周期（`hydrating`/`error` 恢复态、失败重试保留凭证、世代竞态与缓存清理、字段映射）、未登录重定向防开放重定向以及顶栏账号操作。
- `quality/ci-gates`: 扩展后端集成验收与 CI 流水线能力，新增真实 `redis:7-alpine` 服务容器、隔离测试键空间及真实 MySQL/Redis 并发与故障集成测试门禁。

## Impact

- **后端模块与基座边界**：
  - **新增核心模块**：`backend/app/module/system/`（`layer: 'core'`，`requires: []`）。
  - **新增对外 `api/` 门面**：`backend/app/module/system/api/UserApi.php`（显式具名批量查询方法，非魔术代理）。
  - **新增 `event/` 契约**：`backend/app/module/system/event/{AdminLoginSucceededEvent,AdminLoginFailedEvent,AdminLoggedOutEvent}.php`（预留给第三阶段 `ops` 运维模块订阅）。
  - **修改 `common/` 基座与装配配置**：`backend/app/common/exception/`（补充 `409`/`429`/`503` 业务异常）、`backend/app/common/auth/AuthContext.php`（请求级会话令牌哈希）、`backend/app/common/http/JsonSerializer.php`（显式 DB 时间格式化）、`backend/config/dependence.php`（将 `AuthenticatorInterface` 切换为 `system` 模块认证器实现）。保持 `common -> module` 零反向依赖。
- **前端模块与基座边界**：
  - **新增前端模块**：`frontend/src/modules/system/`（仅经 `index.ts` 导出模块清单，并在 `frontend/src/modules/index.ts` 显式装配）。
  - **修改前端基座与原语**：`frontend/src/common/{auth,http,module}/`、`frontend/src/app/{router.tsx,layouts/AdminLayout.tsx,providers/AppProviders.tsx}`、`frontend/src/components/ui/`；继续严守 ESLint 禁止 `src/common/*` 引用 `src/modules/*` 及 `src/app/*` 仅引用 `src/modules/index.ts`。
- **数据库迁移、权限码、路由鉴权与 CI 变更**：
  - **数据库迁移与 Seed**：新增 `sys_user` 建表 Phinx 迁移（含 `session_version`，无 `created_by`）及幂等超级管理员 Phinx Seed（`backend/database/migrations/`、`backend/database/seeds/`）。
  - **新增权限码（7 个）**：`system:user:list`、`system:user:view`、`system:user:create`、`system:user:update`、`system:user:reset-password`、`system:user:kick`、`system:user:delete`。
  - **路由鉴权变更**：`POST /api/v1/auth/login` 显式标记 `public`；`POST /api/v1/auth/logout`、`GET /api/v1/auth/me`、`PUT /api/v1/auth/password` 标记 `authenticatedOnly`；`/api/v1/system/users*` 全部绑定对应权限码；全局认证切换为 Redis Token + `session_version` 校验。
  - **CI 变更**：`.github/workflows/ci.yml` 的 `backend-gates` 新增 `redis:7-alpine` 服务容器与 `TEST_REDIS_*` 隔离配置；双端门禁与 `openspec validate system-auth-users --strict` 均须通过。
