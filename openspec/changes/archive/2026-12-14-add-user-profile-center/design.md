# Design

## Context

- 现有认证会话、账号资料与多端有状态令牌已全部收敛在核心模块 `backend/app/module/system/`（`layer: core`、`requires: []`）中：
  - `sys_user` 已包含 `username`、`nickname`、`email`、`phone`、`remark`、`dept_id`、`status`、`is_super_admin`、`session_version`、`last_login_at`、`last_login_ip`、`created_at`、`updated_at`，无需新增数据库列或 Phinx 迁移。
  - `RedisSessionStore` 已维护 `{prefix}auth:token:{sha256}`（含 `user_id`、`session_version`、`issued_at`、`ip`、`ua`，TTL 24h，剩余 `< 12h` 滑动续期）与 `{prefix}auth:user_tokens:{uid}` ZSET 活跃索引（`member = token_hash`，`score = expireAt`，TTL = `tokenTtl + 60s`）。
- 前端壳层 `AdminLayout.tsx` 通过 `ModuleRegistry.accountActions` 渲染左下角账号下拉菜单，当前 `AccountActionDefinition` 仅支持弹窗型操作（`renderDialog`），由 `system` 模块注册「修改密码」弹窗（`ChangePasswordDialog.tsx`）。
- 前端多标签（`TabsProvider`）已自动管理所有已注册且通过路由守卫的受保护页面，全局菜单搜索（`GlobalSearchDialog`）严格与 `user.menus` 同源。

## Goals / Non-Goals

**Goals:**
- 在 `system` 核心模块内提供完整的个人资料查询/更新与个人多端在线会话查询/下线后端接口（全部显式挂载 `auth_only: true`），严守 Workerman 常驻内存安全、零静态请求态、无状态 `BaseTable`、防越权白名单与 Redis fail-closed 503 语义。
- 在前端壳层扩展 `AccountActionDefinition` 支持受提交锁保护的路由跳转操作，以 `/profile` 独立页替换原「修改密码」入口；页面采用「左侧只读账号概览 + 右侧基础资料/修改密码/在线会话三卡片纵向平铺（不分 Tab）」布局。
- 复用既有 `PUT /api/v1/auth/password` 与 `GET /api/v1/auth/me` 契约，保证已有认证测试与消费者零破坏。

**Non-Goals:**
- 不新增头像上传字段与文件存储能力（继续沿用昵称/用户名首字母头像）。
- 不新增个人登录历史接口或由 `system` 反向查询 `ops` 登录日志表（严守 `system(core)` 不反向依赖 `ops(business)` 铁律）。
- 不将 `/profile` 加入左侧业务导航菜单树或 `Ctrl+K` 全局菜单搜索，也不为其引入业务权限码。

## Decisions

### 1. 后端分层职责与显式路由挂载

- **路由定义（`backend/app/module/system/routes.php`）**：
  在既有 `/api/v1/auth/*` 区域新增 5 条显式路由，全部声明 `->setParams(['auth_only' => true])`（匿名返 401，仅限操作当前 `AuthContext::current()->userId()`）：
  - `GET /api/v1/auth/profile` -> `AuthController::profile`（`system.auth.profile.show`）
  - `PUT /api/v1/auth/profile` -> `AuthController::updateProfile`（`system.auth.profile.update`）
  - `GET /api/v1/auth/sessions` -> `AuthController::sessions`（`system.auth.sessions.index`）
  - `POST /api/v1/auth/sessions/revoke-others` -> `AuthController::revokeOtherSessions`（`system.auth.sessions.revoke-others`，静态路径置于参数路径前）
  - `DELETE /api/v1/auth/sessions/{sessionId:[0-9a-f]{32}}` -> `AuthController::revokeSession`（`system.auth.sessions.revoke`）
- **三层边界（严禁 Controller 碰 DB、严禁 ORM/魔术代理/`readonly`）**：
  - `AuthController`：复用 Webman 原生 `Request::post()` 与路由路径参数，调用 `ProfileValidator` 校验入参，委托 `AuthService` 执行业务并返回 `JsonResponder::success()`；对写接口分别标注 `#[AuditLog('修改个人资料')]`、`#[AuditLog('下线其他在线会话')]`、`#[AuditLog('下线其他全部会话')]`。
  - `ProfileValidator`（继承 `BaseValidator`，复用 `webman/validation`）：
    - 校验 `nickname`（必填、去首尾空格、1..64）、`email`（可空、`email`、max:128，前置拦截空串 `""` 守住显式 `null` 语义）、`phone`（可空、`/^[0-9+\-\s]{6,32}$/`，前置拦截空串 `""`）、`remark`（自我简介，可空字符串、去首尾空格、max:255，缺省或 `null` 规范化为空串 `''` 与 `sys_user.remark NOT NULL DEFAULT ''` 对齐）。
    - 返回强类型 array-shape（`@phpstan-type`），显式只提取上述 4 个字段，从根源丢弃任何夹带的 `username`/`status`/`dept_id`/`role_ids`/`is_super_admin`/`session_version`。
  - `AuthService`：
    - `profile(AuthContext $auth)`：经 `RbacResolver::withStableUserContext()` 在一致版本围栏内读取当前用户脱敏行、部门名称（`DeptTable::findNamesByIds`）、启用态绑定角色摘要（通过 `UserRoleTable::findRoleIdsByUserId` + `RoleTable::findSummariesByIds` 过滤 `status = 1`，超管同样如实返回已绑定角色数组并附 `is_super_admin: true`）与 `data_scope`，组装含 `remark`、`last_login_ip`、`created_at`、`updated_at` 的完整个人资料载荷。
    - `updateProfile(AuthContext $auth, array $validated)`：在 `TransactionManager::run()` 事务内调用 `UserTable::findByIdForUpdate($userId)` 锁定当前用户行，复核账号存在且 `status === UserStatus::ENABLED->value`（若并发被禁用/删除则抛 `AuthException` 返回 401）；仅写入 `UserTable::PROFILE_WRITABLE_COLUMNS`（`nickname`、`email`、`phone`、`remark`、`updated_at`），**不递增 `session_version`**（不踢出任何在线会话），提交后返回最新 `profile($auth)` 载荷。
    - `listSessions(AuthContext $auth)` / `revokeSession(AuthContext $auth, string $sessionId)` / `revokeOtherSessions(AuthContext $auth)`：统一从 `AuthContext` 读取 `$userId` 与当前 `$tokenHash`，结合当前数据库/上下文 `session_version` 与 `RedisSessionStore` 完成在线会话查询与单/批量剔除。
  - `UserTable`：新增常量 `PROFILE_WRITABLE_COLUMNS = [self::NICKNAME, self::EMAIL, self::PHONE, self::REMARK, self::UPDATED_AT]` 与无状态静态更新方法 `updateProfile(int $id, array $data): int`，保持零 `static` 属性。

### 2. Redis 在线会话派生 `session_id` 与防越权设计

- **为何不直接暴露 `token_hash`**：虽然 `token_hash` 是 Bearer Token 的 SHA-256 摘要，但将其直接暴露给浏览器接口并作为路径参数存在不必要的内部索引键泄露面。
- **派生方案（零 Redis 结构变更、零额外存储键）**：
  - 在 `RedisSessionStore` 中增加纯函数 `deriveSessionId(string $tokenHash): string`，计算 `substr(hash('sha256', 'bird-session-id:' . $tokenHash), 0, 32)`（32 位小写十六进制，与路由正则 `{sessionId:[0-9a-f]{32}}` 对齐）。
  - **列出活跃会话 `listActiveSessions(int $userId, int $activeSessionVersion, ?string $currentTokenHash)`**：
    1. 先 `zremrangebyscore` 清理 `{prefix}auth:user_tokens:{uid}` 中 `score <= now` 的过期索引成员，再以 `zrange($indexKey, 0, -1)` 拉取剩余令牌哈希。
    2. 对每个 `$hash` 读取 `{prefix}auth:token:{$hash}` 与权威剩余生存期 `ttl($tokenKey)`：若键已过期缺失、`$ttl <= 0`、JSON 损坏、`$payload['user_id'] !== $userId` 或 `$payload['session_version'] !== $activeSessionVersion`，顺带 `zrem` 清理悬空成员；有效会话转为脱敏条目 `{ session_id, is_current, ip, user_agent, issued_at, expires_at }`（`expires_at` 由 `$now + $ttl` 经 `JsonSerializer` 统一输出 `Asia/Shanghai` ISO 8601，兼容 phpredis / predis 与离线内存测试连接）。
    3. 按 `is_current DESC, issued_at DESC, session_id ASC` 确定性排序，避免前端列表抖动。
  - **下线单个会话 `revokeSessionById(int $userId, int $activeSessionVersion, string $sessionId, ?string $currentTokenHash)`**：
    - 若 `$currentTokenHash !== null && self::deriveSessionId($currentTokenHash) === $sessionId`，抛出 `ValidationException`（HTTP 422，`session_id` 字段明细提示当前设备请使用退出登录）。
    - 仅遍历**当前用户 `$userId`** 的 ZSET 成员寻找匹配 `deriveSessionId($hash) === $sessionId` 且有效（`session_version` 一致且 token 键存在）的条目，找到则删除 `{prefix}auth:token:{$hash}` 并 `zrem`；未找到则抛 `NotFoundException`（HTTP 404）。由此在数据结构层面彻底阻断跨账号越权下线。
  - **下线其他全部会话 `revokeOtherSessions(int $userId, int $activeSessionVersion, ?string $currentTokenHash)`**：
    - 先只读扫描当前用户 ZSET，筛选 `$hash !== $currentTokenHash` 的全部成员并统计仍在有效期且 `session_version` 匹配的活跃会话数 `revoked_count`；**先批量 `del` 对应令牌键，仅在 `del` 成功后才 `zrem` 移除索引成员**（若 `del` 中途故障返回 503，仍有效的其他设备继续保留在 ZSET 中可追踪与重试下线；保留 `$currentTokenHash` 及其令牌键完好无损）。
  - **常驻内存与容错语义**：`RedisSessionStore` 保持无请求态，所有 Redis 异常走既有 `failClosed()` 记录含 `X-Request-Id` 的错误日志并抛 HTTP 503。

### 3. 前端壳层账号菜单契约扩展（零破坏、零反向依赖）

- **`frontend/src/common/module/types.ts`**：
  将 `AccountActionDefinition` 升级为可静态判别的联合类型（保持对历史测试中弹窗型定义的兼容）：
  ```ts
  export interface AccountLinkActionDefinition {
    key: string;
    label: string;
    order?: number;
    to: string;
    renderDialog?: never;
  }

  export interface AccountDialogActionDefinition {
    key: string;
    label: string;
    order?: number;
    to?: never;
    renderDialog: (props: AccountActionDialogProps) => ReactNode;
  }

  export type AccountActionDefinition =
    | AccountLinkActionDefinition
    | AccountDialogActionDefinition;
  ```
- **`frontend/src/app/layouts/AdminLayout.tsx`**：
  - 下拉菜单渲染 `registry.accountActions` 时，若存在 `action.to`，点击调用 `handleNavigateGuarded(action.to)`（遵守提交锁，若当前页在提交中则阻止离页并提示）；否则按既有逻辑打开对应弹窗（仅对包含 `renderDialog` 的项挂载弹窗节点）。
- **`frontend/src/modules/system/routes.tsx`**：
  - `systemRoutes` 新增 `{ path: '/profile', title: '个人中心', icon: 'User', element: <ProfilePage /> }`（**不设 `permission`**，任意已登录用户均可访问）。
  - `systemMenus` 与后端 `module.php` 均**不添加** `/profile`，保证它不会进入左侧业务菜单树与 `Ctrl+K` 全局菜单搜索；`TabsProvider` 自动以「个人中心」纯标题建签、面包屑自动回退显示「控制台 > 个人中心」。
  - `systemAccountActions` 将 `system-change-password` 替换为 `{ key: 'system-profile', label: '个人中心', order: 10, to: '/profile' }`，并移除原 `components/ChangePasswordDialog.tsx`。
  - `frontend/src/modules/system/index.ts` 对外导出面（`systemModule: ModuleDefinition`）保持不变。

### 4. `ProfilePage` 显式布局、状态分层与竞态/防重设计

- **页面布局（全部复用既有 shadcn/ui 原语）**：
  - 顶部页头：标题「个人中心」与副标题说明。
  - 主体双栏响应式网格（`grid-cols-1 lg:grid-cols-12 gap-6`）：
    - **左侧（`lg:col-span-4`）只读账号概览卡片**（`Card`、`Avatar`、`Badge`、`Separator`）：首字母头像、昵称、`@username`、超管标识与所属启用角色徽章列表、所属部门、5 档数据范围摘要文案、注册时间、最近登录时间与最近登录 IP。
    - **右侧（`lg:col-span-8`）纵向 3 张独立卡片直接平铺（无 Tab 切换）**：
      1. **基础资料卡片**：`react-hook-form` + `zod`（`profileSchema` 对齐后端规则），字段为 `nickname`（`Input`）、`email`（`Input`）、`phone`（`Input`）、`remark`（`Textarea`，标签「自我简介」）；提供「重置」与「保存修改」按钮；提交前将空白 `email`/`phone` 转 `null`、调用 `PUT /api/v1/auth/profile`；支持 422 字段级错误回填（`applyApiValidationErrors`）；成功后更新/失效 `['system', 'auth', 'profile']` 缓存、调用 `await refreshUser()`（若 `refreshUser()` 因网络暂不可用失败仅告警不掩盖资料已保存）并弹 `notify.success('个人资料已更新')`。
      2. **修改密码卡片**：`react-hook-form` + `zod`（复用既有 `changePasswordSchema`），字段为 `current_password`、`new_password`、`new_password_confirmation`；提交调用 `PUT /api/v1/auth/password`，处理 422 字段回填与 503 会话清理告警，成功后重置表单、弹 `notify.success('密码修改成功，请重新登录')`、`clearSession()` 并 `navigate('/login', { replace: true })`。
      3. **在线会话卡片**：头部带手动刷新按钮（接入 `useManualRefetch` 防止取消/卸载/切会话误弹）与「下线其他全部设备」按钮（仅存在其他活跃会话时可点）；列表区渲染加载态、空态、错误态（带重试），每条会话展示「当前设备」徽章（当前会话不显示下线按钮）、IP、简化设备/浏览器摘要（完整 UA `title` 悬停可见）、登录时间与过期时间；点击单设备「下线」或「下线其他全部设备」先弹 `ConfirmActionDialog` 二次确认，成功后刷新 `['system', 'auth', 'sessions']` 并弹出成功提示。
- **并发与防重控制**：
  - 三个写操作（保存资料、修改密码、下线会话）各自绑定独立 `mutationKey` 与 `useSubmitLock`（分别为 `'profile-update'`、`'profile-change-password'`、`'profile-revoke-session'`），提交期间禁用对应按钮并阻止离页切签。
  - `ProfilePage` 仅通过 `useRestoreTabScroll('/profile', !profileQuery.isPending)` 恢复滚动位置，不把敏感密码输入或表单草稿存入 `TabsProvider` 内存状态。

## Risks / Trade-offs

- **资料更新后并发旧资料覆写草稿的风险**：若用户正在编辑基础资料时触发窗口失焦重拉，直接覆盖表单会丢失未保存输入。应对：仅在 `profileQuery.data` 首次加载或 `updated_at` 变化且当前表单 `!isDirty`（或保存成功刚完成）时同步重置表单默认值。
- **在线会话列表规模与 Redis 循环读取**：单个管理员通常只有个位数到数十个并发设备，遍历本人 ZSET 并读取对应 token 键的开销极低；同时顺带清理已过期和旧 `session_version` 的悬空成员，避免 ZSET 长期积累脏数据。
- **移除 `ChangePasswordDialog.tsx` 对既有测试的影响**：原 `auth-session-shell.test.tsx` 等测试可能直接触发账号菜单中的「修改密码」弹窗，实施阶段需同步更新对应测试用例改为验证账号菜单点击「个人中心」进入 `/profile` 并完成改密流程。
