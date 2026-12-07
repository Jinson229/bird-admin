# Proposal

## Why

Change 2a（`system-dept-menu`）已落地组织部门树、动态菜单树及命令行/后台一键同步机制，但当前尚无角色与授权关联表，普通管理员登录后权限集合为空且缺乏真实 5 档数据范围隔离，无法按组织与岗位精细分权。作为第二阶段（RBAC 与组织架构）的收官切片（Change 2b），本变更交付角色全生命周期管理、菜单功能授权、5 档数据权限并集计算与强制执行、全局 `rbac_version` 强一致权限缓存、非超管防权限提升护栏以及管理员多角色绑定，使管理后台的 RBAC 与数据范围隔离体系完整闭环。

## What Changes

- **RBAC 数据表与全局版本表（`backend/database/migrations/`）**：
  - 新增 Phinx 迁移创建 5 张新表：`sys_role`（`id`、`code` 唯一不可变、`name`、`data_scope` `1..5` 默认 `4`、`sort`、`status`、`remark`、`created_at`、`updated_at`）、`sys_user_role`（`PRIMARY KEY(user_id, role_id)` + `idx_sys_user_role_role_id`）、`sys_role_menu`（`PRIMARY KEY(role_id, menu_id)` + `idx_sys_role_menu_menu_id`）、`sys_role_dept`（`PRIMARY KEY(role_id, dept_id)` + `idx_sys_role_dept_dept_id`）及单行全局版本表 `sys_rbac_meta`（`id = 1`, `rbac_version = 1`, `updated_at`），不改动 `sys_user`/`sys_dept`/`sys_menu` 结构。
- **后端角色管理、5 档数据权限与防权限提升（`backend/app/common/auth/` & `backend/app/module/system/`）**：
  - 扩展 `DataScopeGuard` 新增列表查询范围过滤 `applyToQuery()` 与写入部门归属护栏 `assertDeptAllowed()`，与既有 `assertOwnerOrScope()` 共同构成列表、单条、写操作三层数据权限防线。
  - 新增 `DataScopeType` 枚举（`1=ALL`、`2=DEPT_AND_CHILD`、`3=DEPT_ONLY`、`4=SELF`、`5=CUSTOM`）、无状态表类（`RoleTable`、`UserRoleTable`、`RoleMenuTable`、`RoleDeptTable`、`RbacMetaTable`）、`RbacResolver`、`RoleValidator`、`RoleService`、`RoleApi`（`findByIds`、`findRoleSummariesByUserIds` 防 N+1）与 `RoleController`。
  - 落地全局 `rbac_version` 强一致权限缓存：凡角色、用户角色/部门、菜单权限/状态、部门树结构/状态变更，在同一数据库写事务内原子递增 `rbac_version`；`RedisTokenAuthenticator` 与 `AuthService::login` 校验缓存 `rbac_version` 一致性，不一致立即回源 `RbacResolver` 重算（含启用祖先链权限截断与 5 档多角色 Union 合并），提交后开始鉴权的下一请求生效且免疫 Redis 清理失败脏权限。
  - 落地统一全链路并发锁顺序（`sys_dept → sys_menu → sys_role → sys_user → sys_rbac_meta`）：删除被角色引用的部门（`sys_role_dept`）、删除被角色引用的菜单（`sys_role_menu`）与删除被管理员引用的角色（`sys_user_role`）均在锁内拒绝并返回 HTTP `409`，彻底杜绝悬空外键；删除用户同步清理 `sys_user_role`，删除角色同步清理 `sys_role_menu`/`sys_role_dept`。
  - 落地非超管防权限提升护栏：非超管创建/编辑/删除角色不可授予超出自身权限码集合或数据范围的权限（不可操作高权角色），给用户分配角色不可赋予超集角色且禁止修改自身角色列表（均返 HTTP `403`）。
  - 增强管理员接口（`/api/v1/system/users*`）：全面接入 5 档 `DataScopeGuard`（列表过滤、详情/编辑/改密/强退/删除单条范围检查、新建/编辑目标部门检查），支持按 `role_id` 筛选、最多两次固定 SQL 批量装配 `role_ids`/`roles` 防 N+1，支持创建/编辑绑定或清空 `role_ids`（保留原禁用角色不变允许保存其他资料）。
  - 注册 7 条新路由（含仅需登录的 `GET /api/v1/system/roles/options`、标准分页 `GET /api/v1/system/roles` 与 CRUD）与 5 个新权限码（`system:role:{list,view,create,update,delete}`），并在 `system/module.php` 声明 `system.roles` 菜单与按钮（支持 `system:sync-menus` 及后台一键同步自动落库）。
- **前端角色管理页与管理员多角色绑定（`frontend/src/common/`、`frontend/src/components/ui/`、`frontend/src/modules/system/`）**：
  - 使用官方 `shadcn` CLI 补充 `checkbox.tsx` 纯展示原语；升级 `AuthProvider` 强类型映射 `data_scope` 为 `user.dataScope`。
  - 新增 `api/roles.ts`、`components/TreeCheckboxPicker.tsx`、`components/RoleFormDialog.tsx`（菜单树勾选 + 5 档数据范围联动自定义部门树勾选 + 64 位字符串 ID 保真 + 外层 `useMutation` 防重锁）与 `pages/RolesPage.tsx`（标准分页表格、筛选排序、按钮级权限隐藏、删除确认与缓存联动）。
  - 升级 `UsersPage` 与 `UserFormDialog`：消费 `GET /api/v1/system/roles/options`（不依赖 `system:role:list`），列表新增角色列与按角色筛选，表单支持多角色勾选（保留已禁用原角色提示，64 位字符串 ID 保真）；更新 `routes.tsx` 注册 `/system/roles` 与 5 个新权限码。

## Capabilities

### New Capabilities
- `system/role-management`: 角色全生命周期与授权管理，覆盖 `sys_role`/`sys_user_role`/`sys_role_menu`/`sys_role_dept`/`sys_rbac_meta` 持久化结构、标准分页查询与仅登录角色下拉选项、5 档数据权限与菜单权限授权、全局 `rbac_version` 强一致权限解析、非超管防权限提升护栏、跨模块批量门面 `RoleApi` 及前端角色管理交互。

### Modified Capabilities
- `backend/http-contract`: 扩展 `DataScopeGuard` 支持列表查询过滤 `applyToQuery()` 与写入部门归属校验 `assertDeptAllowed()`，与单条校验构成 5 档数据权限完整执行契约。
- `system/auth-session`: 扩展有状态会话鉴权校验全局 `rbac_version` 强一致回源重算真实 `permissions`（按祖先启用链生效）与 5 档 `data_scope` 并集，登录与 `/me` 返回真实 `permissions`、`data_scope` 与按权限裁剪的多级导航 `menus`。
- `system/user-management`: 全面接入 5 档 `DataScopeGuard` 过滤与写入防越权，扩展按 `role_id` 筛选、批量装配 `role_ids`/`roles`、多角色分配防提权护栏与前端用户角色绑定交互，并在删用户时清理 `sys_user_role`。
- `system/dept-management`: 扩展部门受保护硬删除护栏拦截仍被角色自定义数据权限（`sys_role_dept`）引用的部门（HTTP `409`），并在部门树变更事务内递增全局 `rbac_version`。
- `system/menu-management`: 扩展菜单受保护硬删除护栏拦截仍被角色授权（`sys_role_menu`）引用的菜单（HTTP `409`），并在菜单变更及一键同步事务内递增全局 `rbac_version`。

## Impact

- **后端模块与基座边界**：
  - **修改 `common/` 基座**：`backend/app/common/auth/DataScopeGuard.php`（新增 `applyToQuery()`、`assertDeptAllowed()`，保持零业务模块依赖）。
  - **新增对外 `api/` 门面**：`backend/app/module/system/api/RoleApi.php`（显式具名 `findByIds` 与 `findRoleSummariesByUserIds`）。
  - **扩展 `system` 核心模块**：新增 `enum/DataScopeType.php`、`table/{RoleTable,UserRoleTable,RoleMenuTable,RoleDeptTable,RbacMetaTable}.php`、`validator/{RoleListValidator,RoleValidator}.php`、`service/{RbacResolver,RoleService}.php`、`controller/RoleController.php`，并更新 `module.php`、`routes.php`、`RedisSessionStore.php`、`RedisTokenAuthenticator.php`、`AuthService.php`、`UserService.php`、`UserListValidator.php`、`UserValidator.php`、`DeptService.php`、`MenuService.php`、`SystemDefaultsInitializer.php`。
- **前端模块与基座边界**：
  - **修改前端基座与原语**：`frontend/src/common/auth/AuthProvider.tsx`（新增 `dataScope` 强类型映射）、`frontend/src/components/ui/checkbox.tsx`（通过官方 `shadcn` CLI 安装）。
  - **扩展前端 `system` 模块**：新增 `api/roles.ts`、`components/{TreeCheckboxPicker,RoleFormDialog}.tsx`、`pages/RolesPage.tsx`，更新 `types.ts`、`routes.tsx`、`api/users.ts`、`components/UserFormDialog.tsx`、`pages/UsersPage.tsx`。
- **数据库迁移、权限码与路由鉴权变更**：
  - **数据库迁移**：新增创建 `sys_role`、`sys_user_role`、`sys_role_menu`、`sys_role_dept`、`sys_rbac_meta` 表的 Phinx 迁移。
  - **新增权限码（5 个，全模块总计 23 个）**：`system:role:{list,view,create,update,delete}`。
  - **新增路由（7 条，全模块总计 31 条）**：`GET /api/v1/system/roles/options`（仅需认证）、`GET /api/v1/system/roles/grant-options`（认证及 `system:role:create` 或 `system:role:update`）、标准分页 `GET /api/v1/system/roles`（`system:role:list`）及 `GET/POST/PUT/DELETE /api/v1/system/roles*`。
- **验收门禁**：涉及前后端认证载荷（`data_scope`、`permissions`、`menus`）、管理员与角色接口、数据权限边界及并发锁，需双端全量门禁、真实 MySQL + Redis 并发集成测试与 `openspec validate system-roles-datascope --strict` 全部通过。

## 审计修复范围（2026-12-07）

- 共享角色修改按全部绑定用户的最终部门检查旧授权与新授权；换部门重新检查保留启用角色；敏感账号操作检查目标权限覆盖并锁定当前归属。
- 鉴权、登录与 `/me` 的权限、范围、用户状态和导航采用前后版本围栏与最多三次重试，持续变化返回 503。
- 菜单创建、删除、同步以及编辑授权相关字段仅限超管，普通管理员仅可修改展示元数据。
- 新增 `GET /api/v1/system/roles/grant-options`，角色 create/update 权限可取得最小菜单选项，不依赖 menu:list；编辑入口同时要求 role:view。选项加载失败可重试且禁止保存。
- 明确 CUSTOM 精确 ID（不自动含子树）、本人保底、部门禁用不撤销既有范围；修正批量 SQL 次数与 omitted/null/[] 契约，补充安全回归和真实集成矩阵。
