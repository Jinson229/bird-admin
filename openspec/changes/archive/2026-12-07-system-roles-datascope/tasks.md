# Tasks

## 1. 数据库迁移与基座 DataScopeGuard 扩展

- [x] 1.1 创建 Phinx 迁移 `backend/database/migrations/*_create_sys_rbac_tables.php`（建立 `sys_role`、`sys_user_role`、`sys_role_menu`、`sys_role_dept`、`sys_rbac_meta` 及全部唯一/关联索引，并在 `up()` 中初始化 `sys_rbac_meta (id=1, rbac_version=1)`）。迁移和回滚的真实验收见 5.7。
- [x] 1.2 扩展 `backend/app/common/auth/DataScopeGuard.php` 新增 `applyToQuery()`（列表查询显式分组过滤）与 `assertDeptAllowed()`（写操作目标归属部门范围校验），补充 `backend/tests/Feature/HttpContractTest.php` 单元测试覆盖全部 5 档数据范围并验证通过。

## 2. 后端角色主数据、RbacResolver 与全局 `rbac_version` 强一致鉴权

- [x] 2.1 在 `backend/app/module/system/` 新增 `enum/DataScopeType.php`、`table/{RoleTable,UserRoleTable,RoleMenuTable,RoleDeptTable,RbacMetaTable}.php`（静态无状态白名单列、64 位 ID 规范化与关联存在性共享锁检查）及 `validator/{RoleListValidator,RoleValidator}.php`（分页 `1..100` 422 校验、不可变 `code`、CUSTOM 最终 dept_ids 非空、编辑省略保留 与 64 位字符串 ID 解析），编写单元测试验证白名单与 422 边界通过。
- [x] 2.2 实现 `backend/app/module/system/service/RbacResolver.php`（启用角色 + 祖先链全启用菜单权限提取、5 档多角色 Union 合并、非超管防权限提升子集判定 `assertActorCoversRoleGrant()`），升级 `RedisSessionStore.php`、`RedisTokenAuthenticator.php` 与 `AuthService.php` 接入全局 `rbac_version` 缓存校验、自动回源重算真实 `permissions`/`data_scope` 与 `/login`/`/me` 统一载荷返回；编写单元测试验证 `rbac_version` 递增后在线会话即时生效、父目录禁用权限截断与 5 档并集算法通过。
- [x] 2.3 实现 `backend/app/module/system/service/RoleService.php`、`api/RoleApi.php`（`findByIds` 单次、`findRoleSummariesByUserIds` 最多两次固定批量防 N+1）与 `controller/RoleController.php`，落地统一锁顺序 `sys_dept → sys_menu → sys_role → sys_user → sys_rbac_meta`、非超管防提权与高权角色保护（403）及有用户绑定禁删（409）；同步增强 `DeptService.php`（删部门检查 `sys_role_dept` 返 409 + 变更递增 `rbac_version`）、`MenuService.php`（删菜单检查 `sys_role_menu` 返 409 + 变更递增 `rbac_version`）与 `SystemDefaultsInitializer.php`（同步递增 `rbac_version`）；编写单元测试覆盖全部规则通过。
- [x] 2.4 更新 `system/module.php`（新增 5 个角色权限码总计 23 个，新增 `system.roles` 及 5 个按钮菜单总计 28 个）与 `system/routes.php`（注册 7 条角色路由总计 31 条（含 grant-options），含 `GET /api/v1/system/roles/options` 仅认证访问）；升级 `UserListValidator.php`、`UserValidator.php`、`UserService.php` 与 `UserController.php`（全链路接入 5 档 `DataScopeGuard` 列表/单条/写入防越权、按 `role_id` 筛选、最多两次固定 SQL 批量装配 `role_ids`/`roles`、统一锁序多角色分配与防提权、删用户清 `sys_user_role` 与递增 `rbac_version`）；编写 Feature 测试覆盖 401/403/404/409/422、5 档数据隔离、防提权与前后端菜单路由一致性并验证全量 Pest 单元/特性/架构测试通过。

## 3. 前端角色管理页与管理员多角色绑定升级

- [x] 3.1 使用官方 `shadcn` CLI 安装 `frontend/src/components/ui/checkbox.tsx`，升级 `frontend/src/common/auth/AuthProvider.tsx` 显式映射后端 `data_scope` 为 `user.dataScope`（`deptIds` 为只读字符串数组），并验证 `pnpm typecheck` 与 `pnpm lint` 通过。
- [x] 3.2 在 `frontend/src/modules/system/` 新增 `api/roles.ts`、`components/TreeCheckboxPicker.tsx`、`components/RoleFormDialog.tsx`、`pages/RolesPage.tsx`，更新 `types.ts`、`routes.tsx`、`api/users.ts`、`components/UserFormDialog.tsx`、`pages/UsersPage.tsx`：角色页实现标准分页、筛选排序、菜单树与 5 档自定义部门树勾选、不可变 `code`、64 位字符串 ID 保真、外层 `useMutation` 防重与保存后刷新缓存/会话；用户页消费 `/api/v1/system/roles/options` 实现按角色筛选、角色徽章列与多角色勾选（保留已禁用原角色项）；编写 Vitest 测试覆盖完整状态视图、权限显隐、竞态、防重提交、422 回填与 64 位 ID 保真并验证 `pnpm typecheck`/`lint`/`test`/`build` 通过。

## 4. 真实 MySQL + Redis 集成验证与全量质量门禁

- [x] 4.1 新增真实 MySQL + Redis 集成测试 `backend/tests/Integration/SystemRolesAndDataScopeIntegrationTest.php`，实测 `db:migrate` 5 张新表与回滚、角色/用户/菜单/部门联动递增 `rbac_version` 在线会话即时失效旧权限（无需重登）、5 档 DataScope 真实 SQL 过滤、非超管防提权护栏、同步屏障双连接并发（绑定角色 vs 删除角色、角色自定义部门 vs 删除部门、角色菜单授权 vs 删除菜单）零悬空引用，执行 `TEST_DB_ENABLED=1 TEST_REDIS_ENABLED=1 composer test:integration` 通过。
- [x] 4.2 运行全量范围匹配门禁：`openspec validate system-roles-datascope --strict`、后端 `composer validate --strict` / `composer cs-check` / `composer analyse` / `composer test`、前端 `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build`，全部通过且确认无调试残留。

## 5. 审计修复与补充验收（2026-12-07）

- [x] 5.1 共享角色按所有绑定用户实际部门校验旧/新授权，用户换部门重验保留角色，锁顺序和并发关联复核正确；补负向和正向回归。
- [x] 5.2 重置密码、强退、删除和账号授权/状态变化保护高权普通账号；reset/kick 先锁目标再查范围；补回归。
- [x] 5.3 鉴权、登录、/me 与导航增加前后版本围栏、三次重试及 fail-closed，稳定后缓存，登录失败撤销签发；补确定性时序回归。
- [x] 5.4 菜单 Service 获取 actor，授权拓扑修改/创建/删除/同步限超管，普通管理员保留展示字段编辑；补安全回归。
- [x] 5.5 新增角色 grant-options 最小菜单树接口，角色表单显式加载/错误/重试且选项不完整时禁止提交，编辑要求 view+update；补跨端测试。
- [x] 5.6 补角色列表/分页/通配符/稳定排序/空结果/选项禁用排除和 omitted/null/[] 契约回归；规划与固定 SQL 次数及范围语义一致。
- [x] 5.7 扩展真实 MySQL+Redis 迁移 down/up、五档 SQL 完整矩阵、在线拓扑变更和引用/敏感操作双向并发屏障；仅在隔离测试库运行后完成验收。
- [x] 5.8 执行后端 cs-fix/cs-check/analyse/test、前端 typecheck/lint/test/build、OpenSpec strict，更新修复报告并准确记录真实集成证据。
