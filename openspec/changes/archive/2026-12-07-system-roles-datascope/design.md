# Design

## Context

本变更作为第二阶段（组织架构与 RBAC）的收官切片（Change 2b），在 Change 2a（`system-dept-menu`）已落地的组织部门树与动态菜单树基础上，补齐角色管理（`sys_role`）、授权关联（`sys_user_role`/`sys_role_menu`/`sys_role_dept`）、单行全局版本表（`sys_rbac_meta`）、5 档数据权限（`DataScopeType` 与 `DataScopeGuard` 三层执行）、全局 `rbac_version` 强一致权限缓存重算、非超管防权限提升护栏以及管理员多角色绑定。动机与范围见 `proposal.md`，行为契约见 `specs/` 下 6 份规范文件。

## Goals / Non-Goals

**Goals:**
- 通过单行全局 `sys_rbac_meta.rbac_version`（在角色/用户角色或部门/菜单/部门树变更的同一数据库事务内原子 `+1`）驱动 `RedisTokenAuthenticator` 自动检测过期缓存并回源重算真实 `permissions` 与 5 档 `data_scope` 并集，实现提交后开始鉴权的下一请求生效且免疫 Redis 清理失败脏权限。
- 严格遵循全局表加锁拓扑顺序 `sys_dept → sys_menu → sys_role → sys_user → sys_rbac_meta`，杜绝双连接并发删改引起的悬空外键（`sys_user_role`/`sys_role_menu`/`sys_role_dept`）与锁顺序反转死锁。
- 落地非超管防权限提升护栏（角色授权、角色管理、用户角色分配、禁止非超管改自身角色）与 5 档 `DataScopeGuard` 列表/单条/写操作三层防越权。
- 前后端全链路坚持 64 位大整数十进制字符串 ID 保真、外层 `useMutation` + `Dialog` 防重提交与官方 `shadcn/ui`（Base UI）组件规范。

**Non-Goals:**
- 不实现运维监控/登录操作日志/字典/缓存管理（归 Change 3 `ops` 运维模块）。
- 不引入 ORM、`readonly`、魔术方法代理或隐式软删除 `deleted_at`。

## Decisions

### 1. 数据库迁移与 5 张 RBAC 表设计

- Phinx 迁移文件：`backend/database/migrations/*_create_sys_rbac_tables.php`（双向 `up()`/`down()` 可逆）：

| 表名 | 核心列与索引 |
| --- | --- |
| `sys_role` | `id` (`BIGINT UNSIGNED PK`), `code` (`VARCHAR(64) NOT NULL`, `uk_sys_role_code`), `name` (`VARCHAR(64) NOT NULL`), `data_scope` (`TINYINT UNSIGNED NOT NULL DEFAULT 4`), `sort` (`INT UNSIGNED NOT NULL DEFAULT 0`), `status` (`TINYINT UNSIGNED NOT NULL DEFAULT 1`, `idx_sys_role_status`), `remark` (`VARCHAR(255) NOT NULL DEFAULT ''`), `created_at`, `updated_at` |
| `sys_user_role` | `user_id` (`BIGINT UNSIGNED NOT NULL`), `role_id` (`BIGINT UNSIGNED NOT NULL`), `PRIMARY KEY (user_id, role_id)`, `KEY idx_sys_user_role_role_id (role_id)` |
| `sys_role_menu` | `role_id` (`BIGINT UNSIGNED NOT NULL`), `menu_id` (`BIGINT UNSIGNED NOT NULL`), `PRIMARY KEY (role_id, menu_id)`, `KEY idx_sys_role_menu_menu_id (menu_id)` |
| `sys_role_dept` | `role_id` (`BIGINT UNSIGNED NOT NULL`), `dept_id` (`BIGINT UNSIGNED NOT NULL`), `PRIMARY KEY (role_id, dept_id)`, `KEY idx_sys_role_dept_dept_id (dept_id)` |
| `sys_rbac_meta` | `id` (`TINYINT UNSIGNED PK`), `rbac_version` (`BIGINT UNSIGNED NOT NULL DEFAULT 1`), `updated_at` (`DATETIME NOT NULL`)；迁移时初始化主键 `id = 1, rbac_version = 1` |

- 全部对应无状态静态表类（继承 `BaseTable`，零 `static` 属性，显式列白名单）：`RoleTable`、`UserRoleTable`、`RoleMenuTable`、`RoleDeptTable`、`RbacMetaTable`。
- `RbacMetaTable::currentVersion(): int`（主键 `id=1` 单行点查，未建行时兜底返回 `1`）；`RbacMetaTable::bumpVersion(): int`（事务内原子自增 `rbac_version = rbac_version + 1`，若尚无行则先幂等插入 `id=1, rbac_version=2`）。

### 2. 全局 `rbac_version` 强一致权限解析（`RbacResolver` + `RedisTokenAuthenticator`）

- **`RedisSessionStore` 缓存结构升级**：
  - `ctx:{uid}` 增加整型字段 `rbac_version`（默认缺省 `0`，保证老缓存升级后首请求自动回源重算！）。
- **鉴权稳定读取入口 `RbacResolver::withStableUserContext()`**：
  - 先读取全局版本与用户权威字段；缓存只有 status/is_super_admin/session_version/dept_id/rbac_version 全部匹配才复用；
  - 缓存失配时调用 resolveForUser()，随后组装调用方载荷，再读取用户授权字段与全局版本；不一致重试，三次失败返回 503；
  - 令牌 session_version 在每次尝试内检查，账号失效返回 401；只对稳定结果尽力回写 ctx，缓存写失败不阻断当前已验证结果。
- **`RbacResolver` 精确语义**：
  1. **超管（`is_super_admin === true`）**：`permissions = []`（`AuthContext::hasPermission()` 无条件放行），`data_scope = ['all' => true, 'self_only' => false, 'dept_ids' => []]`；
  2. **普通管理员功能权限 `permissions`（启用角色 + 祖先链全启用菜单）**：
     - 查询该用户绑定且 `sys_role.status = 1` 的启用角色集合；若为空返回 `permissions = []` 与 `self_only` 数据范围；
     - 查出启用角色在 `sys_role_menu` 中绑定的 `menu_id` 集合，结合内存完整 `sys_menu` 行集验证：节点自身 `status === 1` **且沿 `parent_id` 上溯至根的全部祖先节点均为 `status === 1`**，才提取其非空 `permission_code`（`visible = 0` 仅隐藏侧边栏展示，不影响接口授权！）；去重升序返回 `list<string>`；
  3. **普通管理员 5 档 `data_scope` 多角色 Union 并集**：
     - `DataScopeType` 枚举：`ALL = 1`、`DEPT_AND_CHILD = 2`、`DEPT_ONLY = 3`、`SELF = 4`、`CUSTOM = 5`；
     - 任一启用角色为 `ALL (1)` → `['all' => true, 'self_only' => false, 'dept_ids' => []]`；
     - 否则汇总允许的部门 ID 并集 `$deptIds`：
       - `DEPT_AND_CHILD (2)`：当用户 `$deptId !== null` 时，调用 `DeptTable::findDescendantIds($deptId)` 纳入自身及全部子孙；若 `$deptId === null` 贡献空集；
       - `DEPT_ONLY (3)`：当 `$deptId !== null` 时纳入 `$deptId`；
       - `CUSTOM (5)`：读取该角色在 `sys_role_dept` 中的 `dept_id` 集合并入；
       - `SELF (4)`：不扩充部门集（`DataScopeGuard` 天然允许本人 `ownerId === userId`）；
     - 去重升序输出 `['all' => false, 'self_only' => $deptIds === [], 'dept_ids' => $deptIds]`。
- **`AuthService::login()` 与 `/api/v1/auth/me` 一致性**：
  - `AuthService::login()` 签发令牌后在 `withStableUserContext()` 内解析权限、组装部门名称和导航树，通过后置围栏才写缓存并返回；`/me` 在同一入口重算并复核令牌版本；`AuthService::buildAuthUserPayload()` 增加 `data_scope` 字段（`{ all: bool, self_only: bool, dept_ids: list<int> }`），两接口结构完全一致。

### 3. 三层 `DataScopeGuard` 强制执行与非超管防权限提升护栏

- **扩展 `backend/app/common/auth/DataScopeGuard.php`**：
  - `applyToQuery(Builder $query, AuthContext $auth, string $deptColumn = 'dept_id', string $ownerColumn = 'id'): void`：
    - 超管或 `all === true` → 不加条件；
    - `dept_ids` 非空 → `$query->where(static function (Builder $sub) use (...) { $sub->whereIn($deptColumn, $deptIds)->orWhere($ownerColumn, $auth->userId()); })`；
    - 仅本人 → `$query->where($ownerColumn, $auth->userId())`。
  - `assertDeptAllowed(AuthContext $auth, ?int $targetDeptId): void`：
    - 超管或 `all === true` → 放行；
    - 否则 `$targetDeptId` 必须非 `null` 且位于 `$auth->dataScope()['dept_ids']` 内，否则抛 `ForbiddenException`（403）。
  - 既有 `assertOwnerOrScope($auth, $resourceOwnerId, $resourceDeptId)` 保护单条详情/编辑/重置密码/强制下线/删除。
- **非超管防权限提升护栏（`RoleService` & `UserService`）**：
  - 定义角色权限子集判定方法 `RbacResolver::assertActorCoversRoleGrant(AuthContext $actor, list<string> $rolePermissionCodes, int $roleDataScope, list<int> $roleDeptIds)`：
    - 若 `$actor->isSuperAdmin()` 直接放行；
    - 功能权限子集检查：`$rolePermissionCodes` 中每一条权限码 MUST 满足 `$actor->hasPermission($perm)`，否则抛 `ForbiddenException`（403）；
    - 数据范围子集检查：
      - 若 `$actorScope['all'] !== true`：
        - 禁止 `$roleDataScope === DataScopeType::ALL->value`（403）；
        - 若 `$roleDataScope === DataScopeType::CUSTOM->value`，`$roleDeptIds` 中每一个部门 ID MUST 属于 `$actorScope['dept_ids']`（403）；
        - 若 `$roleDataScope === DataScopeType::DEPT_AND_CHILD->value` 或 `DEPT_ONLY->value`，按目标用户最终部门展开并完全覆盖；无部门用户贡献空集。未绑定的角色模板创建检查操作者至少有部门范围，DEPT_AND_CHILD 还要求范围对子树闭合。
  - 在 `RoleService::update/delete` 前先对**目标角色当前已有授权**执行 `assertActorCoversRoleGrant()`（防止非超管编辑/禁用/删除高权角色），更新时再对**提交的新授权**执行校验；共享角色按全部绑定用户实际部门逐一校验；
  - 在 `UserService::create/update` 时：
    - 非超管禁止修改**自身**的 `role_ids`（若编辑自身且传入了与当前不同的 `role_ids`，直接返 `403`）；
    - 部门未变化时，对本次**新增赋予**的每个角色校验存在（422）、启用（409）且当前操作者权限覆盖该角色（403）；对既有已绑定但已被禁用的角色，若本次未变更保留原 ID 允许保存其他资料（与 Change 2a 禁用原部门语义一致！）。

### 4. 全链路统一并发锁顺序（零悬空外键、预防锁顺序反转死锁）

所有跨表写事务严格按固定拓扑加锁：**`sys_dept → sys_menu → sys_role → sys_user → sys_rbac_meta`**。

| 写操作 | 事务内加锁与引用校验序列 |
| --- | --- |
| `DeptService::delete($deptId)` | `sys_dept (FOR UPDATE)` → 查子部门、`RoleDeptTable::existsByDeptIdForShare($deptId)`（409）、`UserTable::existsByDeptIdForShare($deptId)`（409）→ 删部门 → `RbacMetaTable::bumpVersion()` |
| `MenuService::delete($menuId)` | `sys_menu (FOR UPDATE)` → 查子菜单、`RoleMenuTable::existsByMenuIdForShare($menuId)`（409）→ 删菜单 → `RbacMetaTable::bumpVersion()` |
| `RoleService::create/update` | `sys_dept (非超管锁整个树 FOR SHARE；超管仅 CUSTOM 候选)` → `sys_menu (FOR SHARE)` → `sys_role (更新 FOR UPDATE)` → `sys_user (绑定用户 FOR SHARE)` → 校验唯一/实际范围防提权 → 写 `sys_role` + 覆盖 `sys_role_menu`/`sys_role_dept` → `RbacMetaTable::bumpVersion()` |
| `RoleService::delete($roleId)` | `sys_dept / sys_menu (非超管 FOR SHARE)` → `sys_role (FOR UPDATE)` → 校验防提权、`UserRoleTable::existsByRoleIdForShare($roleId)`（409）→ 删 `sys_role_menu`/`sys_role_dept`/`sys_role` → `RbacMetaTable::bumpVersion()` |
| `UserService::create/update` | `sys_dept (FOR SHARE)` → `sys_menu (非超管 FOR SHARE)` → `sys_role (候选与既有角色 FOR SHARE)` → `sys_user (FOR UPDATE / lockAllSuperAdmins)` → 校验数据范围/防提权 → 写 `sys_user` + `sys_user_role` → `RbacMetaTable::bumpVersion()` |
| `UserService::delete($userId)` | `sys_dept / sys_menu (非超管 FOR SHARE)` → `sys_role (FOR SHARE)` → `sys_user (FOR UPDATE / lockAllSuperAdmins)` → 校验保护护栏与数据范围 → 删 `sys_user_role` + 删 `sys_user` → `RbacMetaTable::bumpVersion()` |
| `UserService::resetPassword/kick` | `sys_dept / sys_menu (非超管 FOR SHARE)` → `sys_role (FOR SHARE)` → `sys_user (FOR UPDATE)` → 锁内复核当前归属/授权 → 更新密码或会话版本 |

同时 `DeptService::create/update`、`MenuService::create/update`、`SystemDefaultsInitializer::syncModuleMenus` 在事务提交前均调用 `RbacMetaTable::bumpVersion()`。

### 5. 路由表、模块清单与前端架构

- **新增 7 条显式路由**（`backend/app/module/system/routes.php`，静态路径 `options` 注册于 `{id:[1-9]\d*}` 之前）：
  - `GET /api/v1/system/roles/options`（`auth_only => true`）
  - `GET /api/v1/system/roles/grant-options`（仅认证中间件，Service 显式要求 role:create 或 role:update）
  - `GET /api/v1/system/roles`（`system:role:list`，标准分页 422 契约）
  - `GET /api/v1/system/roles/{id:[1-9]\d*}`（`system:role:view`）
  - `POST /api/v1/system/roles`（`system:role:create`）
  - `PUT /api/v1/system/roles/{id:[1-9]\d*}`（`system:role:update`）
  - `DELETE /api/v1/system/roles/{id:[1-9]\d*}`（`system:role:delete`）
- **菜单自动同步清单更新**：`system/module.php` 增补 5 个权限码（总计 23 个）与 6 个角色菜单节点（`system.roles` `/system/roles` + 5 按钮，总计 28 个节点），通过 `php webman system:sync-menus` 或菜单页「一键同步菜单」零手工落库。
- **前端组件与状态设计**：
  - 通过 `shadcn add checkbox --yes` 安装官方 Base UI `Checkbox` 原语；
  - `AuthProvider.tsx` 映射 `data_scope` 为 `user.dataScope`（`deptIds` 统一 `readonly string[]` 防 64 位精度丢失）；
  - 新增 `components/TreeCheckboxPicker.tsx` 通用树形勾选组件（支持展开/收起、级联选中/取消或独立勾选展示，全部 ID 保持十进制字符串）；
  - 新增 `components/RoleFormDialog.tsx` 与 `pages/RolesPage.tsx`（外层 `useMutation` + `disablePointerDismissal` 防重，编辑禁改 `code`，`data_scope === '5'` 联动展示自定义部门树勾选，保存/删除后失效 `roles`、`roles/options`、`users` 缓存并调用 `refreshUser()`）；
  - 升级 `UsersPage.tsx` 与 `UserFormDialog.tsx`：消费 `GET /api/v1/system/roles/options`（不依赖 `system:role:list`），列表新增按角色筛选与角色徽章列，新建/编辑表单支持多角色勾选（保留已禁用原角色标签、支持清空 `[]`、64 位字符串 ID 保真）。

## Risks / Trade-offs

- **[鉴权热路径新增单行 `sys_rbac_meta` 主键点查]** → 鉴权需前后点查全局版本，回源需额外查询。尚无性能实测数据，后续以实测延迟评估缓存命中与回源路径。
- **[菜单勾选在前端目录节点与后端权限码生效的关系]** → 后端 `RbacResolver` 对每个已勾选 `menu_id` 检查祖先链全启用即提取 `permission_code`，前端 `TreeCheckboxPicker` 勾选子菜单/按钮时可自动勾选祖先目录或在展示上保持树完整，且后端不强制必须把无权限码的纯目录写入 `sys_role_menu`（勾选或未勾选均正确工作），前后端解耦清晰。

## Migration Plan

1. **数据库迁移**：执行 `php backend/webman db:migrate` 创建 `sys_role`、`sys_user_role`、`sys_role_menu`、`sys_role_dept` 与 `sys_rbac_meta`（并自动插入 `id=1, rbac_version=1`）。
2. **同步新角色菜单节点**：执行 `php backend/webman system:sync-menus`（或在菜单管理页点击「一键同步菜单」）自动写入 `system.roles` 及 5 个按钮权限节点。
3. **验证上线**：重载/重启 Webman Worker，验证超级管理员创建受限角色（例如仅具「本部门及以下」数据权限 + 仅持有 `system:user:list`/`view`）并分配给普通管理员后，普通管理员登录后侧边栏菜单、接口鉴权与 5 档数据范围实时生效。
4. **回滚策略**：切回代码并重载 Webman Worker；默认保留数据表，仅在显式确认清理且已备份前提下通过 `php backend/webman db:rollback -t 20261206000001` 回滚本迁移。

### 6. 审计修复决策

- 角色管理事务先共享锁整个部门树，再锁菜单、目标角色和全部绑定用户。角色排他锁与用户绑定的角色共享锁协调；锁内按每个绑定用户当前部门检查旧/新授权，不能只用操作者部门代替。
- 用户写操作先探测绑定角色，与请求角色合并按 ID 锁角色，再锁目标用户并重读当前关联。发现未锁定角色返回 409，避免在用户锁后补取角色锁。非超管创建和改部门前共享锁部门树，保障子树校验稳定。部门变化重验最终保留的所有启用角色；禁用角色未变时仍可保留。
- 非超管重置密码、强退、删除、状态变化、部门变化和角色变化，必须覆盖目标启用角色的声明功能权限（包括暂被菜单停用截断的潜在授权）及按当前部门展开的数据范围；本人 reset/kick 可以执行，仍受现有权限码要求。禁止本人禁用、删除和修改角色。
- `RbacResolver` 提供无状态稳定读取入口：版本前读 → 用户权威行 → 缓存或角色解析 → 可选用户载荷/导航组装 → 用户授权字段复核 → 版本后读；不一致最多重试三次，耗尽返回 503。仅稳定结果可写缓存或返回。登录失败撤销刚签发令牌，成功事件在稳定载荷完成后派发；`/me` 重验令牌版本。读取完成后提交的变更允许当前在途请求使用完整旧快照，不能返回混合快照。
- 菜单 Service 写入口明确 actor；创建、删除、同步仅超管，普通管理员编辑不得改变 `permission_code`、`status`、`parent_id`、`type`、`route_path`。可信 CLI 使用独立初始化服务。
- 角色 grant-options 仅返回 id、title、permission_code、route_path、selectable、children。过滤非超管未持有权限码，保留必要祖先结构；祖先自身不可授予时标记 selectable=false，前端不自动勾选。前端编辑要求 view+update，选项加载/错误显式提示和重试，完整加载后才挂载表单。
- `findByIds` 一次 SQL，`findRoleSummariesByUserIds` 最多两次固定 SQL，空集合零查询；用户列表批量装配同样没有 N+1。`menu_ids` omitted 保留（创建默认空）、null/[] 清空；CUSTOM 创建或切入须非空，既有 CUSTOM 编辑 omitted 保留，null/[] 在 CUSTOM 下 422，非 CUSTOM 清空部门关联。
- 部门 status=0 阻止新归属，但不撤销既有 DEPT/CUSTOM 范围；CUSTOM(A) 只覆盖 A，不自动包含 A-child；SELF 与其它范围并集始终保留本人。
