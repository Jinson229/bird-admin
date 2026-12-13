# Proposal

## Why

当前管理后台左下角账号菜单仅提供一个独立的「修改密码」弹窗，登录管理员无法自助查看自己的账号概览、所属角色与数据权限范围，也无法维护昵称、邮箱、手机号与自我简介，更无法查看或管理自己账号在多台设备上的在线会话。新增独立的「个人中心」页面替代原有「修改密码」入口，既能把个人资料、安全改密与多端在线会话管理聚合到统一页面，也能为后续个人设置扩展提供清晰的承载空间。

## What Changes

- **后端（`system` 核心模块）**：
  - 新增 `GET /api/v1/auth/profile`（`auth_only`）：返回当前登录管理员的完整脱敏个人资料，包括可自助维护字段（`nickname`、`email`、`phone`、`remark`）与只读概览字段（`id`、`username`、`dept_id`、`dept_name`、`is_super_admin`、`roles` 启用态角色摘要、`data_scope`、`status`、`last_login_at`、`last_login_ip`、`created_at`、`updated_at`）。
  - 新增 `PUT /api/v1/auth/profile`（`auth_only`）：支持当前登录管理员修改本人 `nickname`、`email`、`phone`、`remark`（自我简介）；严格限定可写字段白名单，绝不修改 `username`/`status`/`dept_id`/`is_super_admin`/`role_ids`/`session_version`，保留显式 `null` 语义，记录 `#[AuditLog]`，且不踢出当前在线会话。
  - 新增 `GET /api/v1/auth/sessions`（`auth_only`）：列出当前登录管理员所有仍在有效期内且 `session_version` 匹配的活跃会话（返回服务端派生的不可逆 `session_id`、`is_current`、`ip`、`user_agent`、`issued_at`、`expires_at`，严禁暴露原始 `token_hash`），并清理 ZSET 索引中已过期或失效的悬空成员。
  - 新增 `DELETE /api/v1/auth/sessions/{sessionId}`（`auth_only`）：精准下线当前登录管理员的其他单个在线会话；禁止下线当前设备（返 422）、不存在或非本人会话返 404，记录 `#[AuditLog]`。
  - 新增 `POST /api/v1/auth/sessions/revoke-others`（`auth_only`）：一键下线当前登录管理员除当前设备外的全部其他在线会话并返回 `revoked_count`，保持当前设备会话与 `session_version` 不变，记录 `#[AuditLog]`。
  - 复用现有 `PUT /api/v1/auth/password` 强一致个人改密能力与 `GET /api/v1/auth/me` 会话恢复契约（不破坏现有结构）。
- **前端（`common/` 壳层扩展 + `system` 核心模块）**：
  - 扩展 `frontend/src/common/module/types.ts` 中的 `AccountActionDefinition` 契约，支持路由跳转型账号菜单项（`kind: 'link'` / `to`，同时向后兼容现有弹窗型 `renderDialog` 契约），在 `AdminLayout.tsx` 中走带提交锁保护的站内导航。
  - 在 `system` 模块新增受保护独立页 `ProfilePage`（路由 `/profile`，纯页面标题「个人中心」，仅需登录 `requireAuth: true`，不绑定业务权限码、不加入左侧业务菜单树、也不纳入 `Ctrl+K` 全局菜单搜索；支持 `TabsBar` 多标签、面包屑与滚动恢复）。
  - `ProfilePage` 采用「左侧账号概览卡片 + 右侧纵向三张卡片直接展示（不做 Tab 切换）」布局，依次承载：基础资料编辑（`nickname` / `email` / `phone` / `remark`，保存后同步 `refreshUser()` 刷新侧边栏昵称与头像首字母）、修改密码（承接原 `PUT /api/v1/auth/password` 全端失效并回 `/login` 流程）、在线会话管理（查看、手动刷新、单个下线与下线其他全部设备及二次确认）。
  - 在 `systemAccountActions` 中以「个人中心」（跳转 `/profile`）替换原「修改密码」弹窗入口，并移除不再使用的 `ChangePasswordDialog.tsx`。

## Capabilities

### New Capabilities
- （无：全部能力归属既有 `system/auth-session` 与 `frontend/admin-shell` 能力边界内演进。）

### Modified Capabilities
- `system/auth-session`: 新增当前登录管理员的个人资料查询与自助更新接口（`GET/PUT /api/v1/auth/profile`）以及本人多端在线会话查询与单/批量下线接口（`GET /api/v1/auth/sessions`、`DELETE /api/v1/auth/sessions/{sessionId}`、`POST /api/v1/auth/sessions/revoke-others`）。
- `frontend/admin-shell`: 扩展账号菜单契约支持受提交锁保护的路由跳转型操作项，以独立页面「个人中心」（`/profile`）替换原「修改密码」入口，明确其与多标签、面包屑、全局菜单搜索（不包含 `/profile`）及个人资料/改密/在线会话交互状态的协同规范。

## Impact

- **后端模块边界**：
  - 仅修改核心模块 `backend/app/module/system/`（`routes.php`、`controller/AuthController.php`、`service/AuthService.php`、`service/RedisSessionStore.php`、`validator/ProfileValidator.php`、`table/UserTable.php` 及对应 Pest 测试）。
  - `system` 模块 `requires` 保持 `[]` 不变；**不新增或修改**跨模块 `api/` 门面、`event/` 契约或 `backend/app/common/` 基座。
  - **无数据库迁移**：直接复用 `sys_user` 既有列（`nickname`、`email`、`phone`、`remark` 等）与 Redis 会话索引（`auth:user_tokens:{uid}`、`auth:token:{sha256}`）。
  - **公共响应/分页契约与权限码**：继续遵循 `{ code, msg, data }` + `X-Request-Id` 契约，不新增业务权限码；新增 5 条 `/api/v1/auth/*` 路由均显式声明 `['auth_only' => true]`（拒绝匿名 401，仅限操作当前认证上下文所属账号）。
- **前端模块边界**：
  - 轻微扩展 `frontend/src/common/module/types.ts`、`frontend/src/common/module/registry.ts` 与 `frontend/src/app/layouts/AdminLayout.tsx`（保持 `src/common/` 与 `src/app/` 零直引 `src/modules/`）。
  - 主要业务实现位于 `frontend/src/modules/system/`（新增 `pages/ProfilePage.tsx`，扩展 `api/auth.ts`、`types.ts`、`routes.tsx`，移除旧 `components/ChangePasswordDialog.tsx` 及更新对应 Vitest 测试）。
  - `src/components/ui/` 无业务耦合，直接复用既有 `Card`、`Field`、`Input`、`Textarea`、`Button`、`Badge`、`Avatar`、`Alert`、`AlertDialog`、`Separator`、`Spinner` 等原语组件。
