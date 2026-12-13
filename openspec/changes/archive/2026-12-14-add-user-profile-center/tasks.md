# Tasks

## 1. 后端个人资料与在线会话核心实现（`backend/app/module/system/`）

- [x] 1.1 在 `UserTable.php` 新增 `PROFILE_WRITABLE_COLUMNS`（仅含 `nickname`、`email`、`phone`、`remark`、`updated_at`）与无状态静态更新方法 `updateProfile()`，并在 `validator/ProfileValidator.php` 实现个人资料更新校验器（必填 `nickname` 1..64、可空 `email`/`phone` 拒空串 `""` 守住显式 `null` 语义、可空 `remark` 自我简介最长 255、显式忽略特权字段）；通过 PHPStan 与单元测试验证字段映射和 422 明细。
- [x] 1.2 在 `RedisSessionStore.php` 新增纯派生 `deriveSessionId()`（绝不暴露原始 `token_hash`）、`listActiveSessions()`（过滤过期与旧 `session_version` 并清理 ZSET 悬空成员、按 `is_current DESC, issued_at DESC, session_id ASC` 排序）、`revokeSessionById()`（限定本人 ZSET，当前会话返 422、不存在/他人返 404）与 `revokeOtherSessions()`（保留当前设备并返回 `revoked_count`），均保持 fail-closed 503 语义；通过单元测试验证单/多端会话索引与异常处理。
- [x] 1.3 在 `AuthService.php` 新增 `profile()`（经 `RbacResolver::withStableUserContext()` 装配含部门名、启用态 `roles` 摘要、`data_scope`、`remark`、`last_login_ip`、`created_at`、`updated_at` 的完整个人资料）、`updateProfile()`（事务排他行锁复核启用态、仅写白名单不递增 `session_version`）、`listSessions()`、`revokeSession()` 与 `revokeOtherSessions()`；通过服务层集成测试验证事务并发与零踢出语义。
- [x] 1.4 在 `AuthController.php` 新增 `profile`、`updateProfile`（`#[AuditLog('修改个人资料')]`）、`sessions`、`revokeSession`（`#[AuditLog('下线其他在线会话')]`）、`revokeOtherSessions`（`#[AuditLog('下线其他全部会话')]`）动作，并在 `routes.php` 显式注册 5 条 `['auth_only' => true]` 路由（静态路径 `revoke-others` 置于参数路径 `{sessionId:[0-9a-f]{32}}` 之前）；通过路由注册与 HTTP 响应测试验证 `{ code, msg, data }` 与 `X-Request-Id`。

## 2. 后端 Pest 测试与架构守卫（`backend/tests/`）

- [x] 2.1 新增/补充个人中心与在线会话 Pest Feature 测试：覆盖 `GET/PUT /api/v1/auth/profile` 主路径、显式 `null` 清空与空串 `""` 422、夹带 `is_super_admin`/`status`/`role_ids`/`dept_id`/`username` 忽略防提权、保存后不递增 `session_version`、匿名与禁用账号 401、审计日志落库。
- [x] 2.2 补充多端在线会话 Pest Feature 测试：覆盖 `GET /api/v1/auth/sessions` 排序/当前设备标记/悬空索引清理/不暴露 `token_hash`、`DELETE /api/v1/auth/sessions/{sessionId}` 下线他人设备立即 401/禁止下线当前设备 422/跨账号与不存在 404、`POST /api/v1/auth/sessions/revoke-others` 返回 `revoked_count` 且保留当前会话、以及 Redis 故障返回 503。
- [x] 2.3 运行全量后端测试（含 Architecture Tests）验证未破坏 `system` 模块 `requires: []` 边界、零 `readonly`/ORM/魔术代理/Controller 碰 DB 铁律。

## 3. 前端壳层账号菜单扩展与 `system` 个人中心页面（`frontend/`）

- [x] 3.1 扩展 `frontend/src/common/module/types.ts` 的 `AccountActionDefinition` 支持路由跳转型操作（`to`）并兼容弹窗型操作（`renderDialog`），更新 `frontend/src/app/layouts/AdminLayout.tsx` 使路由型账号菜单项点击时走受提交锁保护的 `handleNavigateGuarded(action.to)` 且仅对弹窗型项渲染弹窗容器；通过类型检查与壳层单测验证。
- [x] 3.2 在 `frontend/src/modules/system/types.ts` 与 `api/auth.ts` 新增个人资料与在线会话强类型契约、Zod 校验 Schema（`profileSchema` 对齐后端规则）及 `fetchCurrentProfile`、`updateCurrentProfile`、`fetchCurrentSessions`、`revokeCurrentSession`、`revokeOtherCurrentSessions` 请求封装（统一经 `httpClient`）。
- [x] 3.3 新增 `frontend/src/modules/system/pages/ProfilePage.tsx`，采用「左侧只读账号概览卡片 + 右侧纵向三张独立卡片（基础资料编辑、修改密码、在线会话管理，不做 Tab 切换）」布局；接入 `useRestoreTabScroll('/profile', ...)`、`useSubmitLock`、`useManualRefetch`、`applyApiValidationErrors`、`ConfirmActionDialog` 与保存后 `refreshUser()` 侧边栏同步。
- [x] 3.4 更新 `frontend/src/modules/system/routes.tsx`：在 `systemRoutes` 注册 `/profile`（纯标题「个人中心」、图标 `User`、无 `permission`，不加入 `systemMenus`），在 `systemAccountActions` 以「个人中心」（`to: '/profile'`）替换原「修改密码」，并移除不再使用的 `frontend/src/modules/system/components/ChangePasswordDialog.tsx`。

## 4. 前端 Vitest 回归测试（`frontend/tests/`）

- [x] 4.1 更新既有 `auth-session-shell.test.tsx` 等受「修改密码」弹窗替换影响的测试，验证左下角账号菜单展示「个人中心」且不再出现原独立「修改密码」弹窗入口，并验证路由型账号操作遵守提交锁且 `/profile` 不出现在左侧业务菜单与 `Ctrl+K` 全局搜索中。
- [x] 4.2 新增 `frontend/tests/profile-center.test.tsx` 覆盖 `/profile` 全链路：任意低权已登录用户直达与未登录重定向 `/login?redirect=%2Fprofile`、多标签纯标题与面包屑、资料加载/失败重试/显式 `null` 清空/422 字段回填/防重提交与 `refreshUser()` 侧边栏昵称同步、页内改密 422/503 与成功后重登、在线会话展示/手动刷新取消不误弹/单设备与全部其他设备二次确认下线及当前设备无下线按钮。

## 5. 双端验收门禁与 OpenSpec 严格校验

- [x] 5.1 执行 `openspec validate add-user-profile-center --strict` 确认变更规范零错误与零警告。
- [x] 5.2 在 `backend/` 执行 `composer cs-fix`、`composer cs-check`、`composer analyse` 与 `composer test`，确保代码规范、PHPStan 静态分析与全量 Pest 测试（含架构测试）全部通过。
- [x] 5.3 在 `frontend/` 执行 `pnpm typecheck`、`pnpm lint`、`pnpm test` 与 `pnpm build`，确保类型安全、模块边界 ESLint、全量单元测试与生产构建全部通过。
