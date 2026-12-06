# Tasks

## 1. 数据库迁移与模块运行基座扩展

- [x] 1.1 创建 Phinx 迁移 `backend/database/migrations/*_create_sys_dept_and_sys_menu_tables.php`（建立 `sys_dept` 含 `parent_id_key` 生成列与 `uk_sys_dept_parent_name` 联合唯一索引、`ancestors` `VARCHAR(512)` 索引，以及 `sys_menu` 含 `uk_sys_menu_code`、`permission_code` 索引，无 `deleted_at`），并验证 `php backend/webman db:migrate --dry-run` 与隔离库迁移/回滚通过。
- [x] 1.2 扩展 `backend/app/common/module/ModuleRegistry.php` 支持 `module.php` 可选 `menus` 解析与启动期完整性校验（`code` 全局唯一、`parent_code` 存在且无环、严格父子类型嵌套矩阵、目录禁绑 `permission_code`、`routes` 权限码归属本模块自身 `permissions`、`menus` 权限码归属本模块或 `requires` 依赖模块 `permissions`），对外暴露 `menus()` 与 `permissionOptions()`；补充 `backend/tests/Unit/Module/ModuleRegistryTest.php` 覆盖合法及全部违规组合并验证通过。

## 2. 后端部门树、菜单树、自动同步命令与用户/认证增强

- [x] 2.1 在 `backend/app/module/system/` 新增 `enum/MenuType.php`、`table/DeptTable.php`、`table/MenuTable.php`（静态无状态白名单列与 `lockAllForUpdate()`、`lockByIdForShare()`、`findDescendantIds()`、`findNamesByIds()`、`findAllOrderedForNavigation()`）及 `validator/DeptValidator.php`、`validator/MenuValidator.php`（含白名单图标校验、完整字段边界、不可变 `code`、严格父子类型字段约束与已注册权限码存在性校验），编写单元测试覆盖全部合法与 422 边界并验证通过。
- [x] 2.2 实现 `backend/app/module/system/service/DeptService.php`、`api/DeptApi.php`、`service/MenuService.php`：落地 `sys_dept` 按 `id ASC FOR UPDATE` 锁树防并发成环、子树 `ancestors` 重算及 512 字节超长返回 422、父子对称状态护栏（禁用有启用子部门、启用/挂入禁用父部门均返 409）、删部门持排他锁查子部门及 `sys_user FOR SHARE` 护栏；落地 `MenuService::assertTreeInvariants()` 提交前整树结构校验（含修改 `type` 与手工节点冲突检测）及导航菜单树自顶向下禁用/隐藏整子树截断与空壳目录裁剪算法；编写单元测试覆盖全部规则并验证通过。
- [x] 2.3 实现无状态初始化服务 `backend/app/module/system/service/SystemDefaultsInitializer.php` 及控制台命令 `command/SyncMenusCommand.php`（`system:sync-menus [--reset]`）与 `command/InitDefaultsCommand.php`（`system:init-defaults [--root-dept] [--reset-menus]`），在 `system/module.php` 显式声明 11 个新权限码（含 `system:menu:sync`）、与前端路由一致的完整 `system` 目录/菜单/按钮 `menus` 清单及新命令；编写命令单元测试验证首次同步、删除后重建恢复、默认保留展示属性、技术字段增量更新、`--reset` 重置展示属性与 `status = 1` 以及同步冲突整批回滚非零退出码通过。
- [x] 2.4 实现 `controller/DeptController.php`、`controller/MenuController.php`（含一键同步入口 `sync`）并在 `system/routes.php` 注册 13 条显式路由（含非分页树接口、`GET /api/v1/system/depts/options` 已认证访问、`GET /api/v1/system/menus/permission-options` 与 `POST /api/v1/system/menus/sync`，全走 Webman 原生 `Route::setParams` 与 `{id:[1-9]\d*}`）；增强 `AuthService.php`（`/login` 与 `/me` 返回完整节点结构 `menus` 与 `dept_name`）、`UserListValidator.php`/`UserValidator.php`/`UserService.php`（支持 `dept_id` 子树/本部门筛选、批量装配 `dept_name`、遵守 `sys_dept FOR SHARE -> sys_user` 统一锁协议绑定新部门，并支持编辑未传保持原值、传 `null` 清空及保留原禁用部门保存其他资料）；编写 Feature 测试覆盖 401/403/404/409/422、无 `system:dept:list` 访问 `depts/options`、后台一键同步菜单及前后端菜单路由一致性并验证 Pest 单元/特性/架构测试全部通过。

## 3. 前端多级动态导航、`refreshUser()` 与部门/菜单/管理员页面升级

- [x] 3.1 使用官方 `shadcn` CLI 在 `frontend/src/components/ui/` 补充缺失纯展示原语（`collapsible.tsx`、`switch.tsx`），新增前后端一致的显式白名单图标映射 `frontend/src/common/module/iconMap.ts`，并验证 `pnpm lint` 与原语层边界规则通过。
- [x] 3.2 升级 `frontend/src/common/auth/AuthProvider.tsx`（强类型递归 `AuthMenuNode`、`deptName` 显式映射，严格区分 `menus: []` 与 `menus: undefined`，新增带 `sessionEpoch` + `refreshSeq` 双防乱序与 401 清理/5xx 保留态的 `refreshUser()`）与 `frontend/src/app/layouts/AdminLayout.tsx`（复用官方 `SidebarMenuSub` + `Collapsible` 渲染多级目录与页面链接、未知图标安全回退、`menus: []` 不回退静态菜单、`menus: undefined` 兼容回退及多级路径 `Breadcrumb`），补充 `frontend/tests/auth-session-shell.test.tsx` 覆盖多级导航、多级面包屑、`menus: []` 不回退静态菜单以及 `refreshUser()` 乱序/401/网络故障用例并验证 Vitest 通过。
- [x] 3.3 在 `frontend/src/modules/system/` 新增 `api/depts.ts`、`api/menus.ts`、`pages/DeptsPage.tsx`、`components/DeptFormDialog.tsx`、`pages/MenusPage.tsx`、`components/MenuFormDialog.tsx`、`components/SyncMenusDialog.tsx`，更新 `types.ts`、`routes.tsx`、`index.ts`、`pages/UsersPage.tsx`、`components/UserFormDialog.tsx`：统一复用外层 `@tanstack/react-query` `useMutation` + `Dialog` `preventClose` 防重模式；`UsersPage`/`UserFormDialog` 消费 `/api/v1/system/depts/options` 并兼容保留已禁用原部门展示项；`DeptsPage` 变更联动失效部门/选项/用户缓存并按需 `refreshUser()`；`MenusPage` 提供受 `system:menu:sync` 控制的「一键同步菜单」入口及可选重置开关确认弹窗、消费 `permission-options` 与 `ModuleRegistry` 已注册路由联动下拉、编辑禁改 `code` 并在保存/同步后调用 `refreshUser()`（刷新失败保留已保存结果并展示非阻塞告警）；编写 Vitest 交互测试覆盖全部状态视图、权限显隐、竞态、防重提交、一键同步、缓存联动与刷新降级反馈并验证通过。

## 4. 真实 MySQL + Redis 集成验证与全量质量门禁

- [x] 4.1 扩展 `backend/tests/Integration/` 真实 MySQL + Redis 集成测试，验证 `db:migrate`、`system:init-defaults`、`system:sync-menus` 幂等同步与冲突回滚、部门同父唯一索引（含根部门）、子树移动重算与 512 字节长度超限 422、双连接并发部门互移防成环、双连接并发「绑定 `dept_id` 与删除该部门」零悬空引用、父子状态对称护栏 409 及 `/api/v1/auth/me` 父目录禁用/隐藏截断整棵子树返回，执行 `TEST_DB_ENABLED=1 TEST_REDIS_ENABLED=1 composer test:integration` 通过。
- [x] 4.2 运行全量范围匹配门禁：`openspec validate system-dept-menu --strict`、后端 `composer cs-check` / `composer analyse` / `composer test`、前端 `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build`，全部通过且确认无调试残留。
