# Proposal

## Why

当前 `bird-admin` 已落地 `system` 核心模块的管理员认证会话、管理员 CRUD 及 `webman/console` 命令行基座，但尚无组织架构（部门树）与可视化菜单管理能力，管理员的 `dept_id` 字段始终为空，前端侧边栏仍为单层静态模块菜单且需要人工维护菜单配置。作为第二阶段（RBAC 与组织架构）的第一片垂直闭环（Change 2a），本变更落地部门树、菜单树、模块声明驱动的命令行自动同步路由权限菜单机制以及前端多级动态侧边栏导航，既彻底消除人工手工录入菜单路由与权限码的痛点、为后续一键安装向导铺路，也为紧接着的 Change 2b（角色授权与 5 档数据权限）夯实组织树与菜单树主数据。

## What Changes

- **模块清单声明驱动的路由/权限/菜单交叉校验（`backend/app/common/module/`）**：
  - 扩展 `module.php` 支持可选 `menus` 声明（目录 `type=1`、页面菜单 `type=2`、按钮 `type=3` 的稳定 `code`、`parent_code`、`type`、`title`、`icon`、`route_path`、`permission_code`、`sort`、`visible`）。
  - 扩展 `ModuleRegistry` 启动期完整性校验：核验 `menu.code` 全局唯一、`parent_code` 存在且无环、严格父子类型嵌套矩阵（目录不可绑权限码且仅挂目录/菜单；页面菜单仅挂按钮；按钮必须挂在页面菜单下且不可作父节点）、`menus` 权限码归属本模块或 `requires` 模块，以及 `routes.php` 权限码归属本模块 `permissions` 清单。
- **部门树与菜单树数据表及 CRUD（`backend/app/module/system/` & `backend/database/migrations/`）**：
  - 新增 Phinx 迁移创建 `sys_dept`（含 `parent_id` 可空、`parent_id_key` 生成列与 `uk_sys_dept_parent_name` 联合唯一索引兜底同父含根节点不重名、`ancestors` `VARCHAR(512)` 首尾斜杠物化路径 `"/"`/`"/1/2/"` 与索引、`name`、`sort`、`status`、`remark`、`created_at`、`updated_at`）与 `sys_menu`（`id`、`parent_id` 可空、`code` 唯一幂等键、`type`、`title`、`icon`、`route_path`、`permission_code`、`sort`、`visible`、`status`、`created_at`、`updated_at`）。
  - 新增部门管理非分页树接口（`GET/POST/PUT/DELETE /api/v1/system/depts*`，权限码 `system:dept:{list,view,create,update,delete}`）、已认证可访问的启用态部门下拉选项接口（`GET /api/v1/system/depts/options`，解耦用户管理页对 `system:dept:list` 的权限依赖）及对外显式薄门面 `DeptApi`（`findByIds`、`getDescendantIds`）：采用 `sys_dept` 按 `id ASC` 排他/共享锁先于 `sys_user` 的统一并发锁协议防并发成环与悬空 `dept_id`；`ancestors` 超 512 字节返 `422`；父子状态对称护栏（禁用有启用子部门、启用或挂入禁用父部门均返 `409`）；有子部门或有管理员归属禁删返 `409`。
  - 新增菜单管理非分页树接口（`GET/POST/PUT/DELETE /api/v1/system/menus*`，权限码 `system:menu:{list,view,create,update,delete}`）与已注册权限下拉选项接口（`GET /api/v1/system/menus/permission-options`）：校验完整字段契约、拒绝未注册权限码、禁止修改已存在菜单 `code`、事务提交前执行全树不变量校验防破坏父子类型矩阵与并发成环，存在子菜单禁删返 `409`。
- **命令行自动生成/同步默认组织与全模块菜单权限树（`backend/app/module/system/command/`）**：
  - 新增 `php webman system:sync-menus [--reset]`（扫描 `ModuleRegistry::instance()->menus()` 按拓扑序幂等同步至 `sys_menu`：新增 `code` 自动插入，包含已删除模块菜单的重建恢复；已有 `code` 默认仅同步技术契约字段 `type`/`route_path`/`permission_code` 并保留后台自定义的展示属性与层级；`--reset` 重置展示属性、层级及 `status = 1`；提交前整树结构校验覆盖手工节点，冲突则整批回滚报非零退出码）。
  - 新增 `php webman system:init-defaults`（幂等创建默认根部门并自动执行 `sync-menus`），抽象出无状态初始化服务为后续整站安装引导命令做准备。
- **既有认证会话与管理员接口增强（`backend/app/module/system/`）**：
  - `POST /api/v1/auth/login` 与 `GET /api/v1/auth/me` 统一扩展返回当前用户可见的多级树形 `menus`（自顶向下遇禁用/隐藏即截断整棵子树，自底向上裁剪空壳目录，按 `sort ASC, id ASC` 排序）及 `dept_name`。
  - `GET /api/v1/system/users`（保持分页 422 契约）支持按 `dept_id` 筛选（默认含子树，`include_children=0` 仅查本部门）并批量装配 `dept_name`（零 N+1）；创建/编辑管理员在统一事务锁协议下支持可选可空 `dept_id`（未传保持原值、传 `null` 清空、保持原禁用部门不变时允许保存其他资料、绑定新非空部门要求存在且启用）。
- **前端多级动态导航与部门/菜单/用户页面升级（`frontend/src/common/`、`frontend/src/app/`、`frontend/src/modules/system/`、`frontend/src/components/ui/`）**：
  - 升级 `AuthProvider` 显式映射后端 `menus` 树（严格区分 `menus: []` 与 `menus: undefined`）与 `deptName`，并新增具备会话世代与请求序号双防乱序保护的 `refreshUser()`。
  - 升级 `AdminLayout`（基于官方 `shadcn/ui` Base UI 体系的 `SidebarMenuSub` + `Collapsible` + 白名单 Lucide 图标映射）优先渲染后端动态多级可折叠目录与页面菜单并同步生成多级 `Breadcrumb`；仅当 `user?.menus === undefined` 时向后兼容回退静态菜单，`menus: []` 不回退静态菜单。
  - 按需通过 `shadcn` CLI 补充 `collapsible`、`switch` 官方原语；新增 `DeptsPage` 与 `MenusPage`（复用现有外层 `@tanstack/react-query` `useMutation` + `Dialog` `preventClose` 防重模式；菜单页联动 `ModuleRegistry` 已注册路由与 `permission-options` 下拉选择；部门变更同步失效部门/选项/用户缓存并按需刷新 `deptName`）；升级 `UsersPage` 与 `UserFormDialog` 消费 `/api/v1/system/depts/options` 支持部门筛选、所属部门展示及归属部门选择/清空。

## Capabilities

### New Capabilities
- `system/dept-management`: 组织架构部门树管理，覆盖 `sys_dept` 物化路径与同父唯一生成列表结构、非分页树与下拉选项查询、创建编辑与统一锁协议防并发成环/悬空引用、512 字节路径边界与父子对称状态护栏、对外批量查询门面 `DeptApi` 及前端部门管理交互。
- `system/menu-management`: 混合模式动态菜单树与命令行自动同步能力，覆盖 `sys_menu` 表结构、严格父子类型矩阵、非分页树与已注册权限下拉选项、完整字段与不可变 `code` 校验、提交前整树结构校验、`php webman system:sync-menus`/`system:init-defaults` 命令行幂等同步及前端菜单管理交互。

### Modified Capabilities
- `backend/module-runtime`: 扩展模块清单 `module.php` 支持可选 `menus` 显式声明、启动期严格类型嵌套与无环校验，以及 `routes` 权限码归属本模块、`menus` 权限码归属本模块或依赖模块的交叉校验。
- `system/auth-session`: 扩展 `POST /api/v1/auth/login` 与 `GET /api/v1/auth/me` 用户载荷返回明确节点结构的树形 `menus`（含父禁用/隐藏截断子树与空壳目录裁剪）与 `dept_name`。
- `system/user-management`: 扩展管理员分页列表按 `dept_id` 筛选与批量补齐 `dept_name`，统一 `sys_dept -> sys_user` 并发锁协议防悬空部门引用，明确编辑 `dept_id` 未传/清空/保持原禁用部门语义及前端部门下拉交互。
- `frontend/admin-shell`: 扩展 `AuthProvider` 显式映射 `menus`/`deptName` 并提供乱序/异常处理完备的 `refreshUser()`，升级 `AdminLayout` 渲染多级动态导航与多级 `Breadcrumb`（明确 `menus: []` 不回退静态菜单）。

## Impact

- **后端模块与基座边界**：
  - **修改 `common/` 基座**：`backend/app/common/module/ModuleRegistry.php`（新增可选 `menus` 解析、严格类型矩阵与路由/权限交叉校验及 `menus()`/`permissionOptions()` 聚合查询）。保持 `common -> module` 零反向依赖，不新增模块间 `requires` 或 `event/` 契约。
  - **新增对外 `api/` 门面**：`backend/app/module/system/api/DeptApi.php`（显式具名 `findByIds` 与 `getDescendantIds`，非魔术代理）。
  - **扩展 `system` 核心模块**：新增 `enum/MenuType.php`、`table/{DeptTable,MenuTable}.php`、`validator/{DeptValidator,MenuValidator}.php`、`service/{DeptService,MenuService,SystemDefaultsInitializer}.php`、`controller/{DeptController,MenuController}.php`、`command/{SyncMenusCommand,InitDefaultsCommand}.php`，并更新 `module.php`、`routes.php`、`AuthService.php`、`UserService.php`、`UserValidator.php`、`UserListValidator.php`。
- **前端模块与基座边界**：
  - **修改前端基座与原语**：`frontend/src/common/auth/AuthProvider.tsx`、`frontend/src/common/module/iconMap.ts`、`frontend/src/app/layouts/AdminLayout.tsx`、`frontend/src/components/ui/`（通过官方 `shadcn` CLI 补充 `collapsible`、`switch` 原语）。严守 ESLint 禁止 `src/common/*` 引用 `src/modules/*` 及 `src/app/*` 仅引用 `src/modules/index.ts`。
  - **扩展前端 `system` 模块**：新增 `api/{depts,menus}.ts`、`components/{DeptFormDialog,MenuFormDialog}.tsx`、`pages/{DeptsPage,MenusPage}.tsx`，更新 `types.ts`、`routes.tsx`、`index.ts`、`pages/UsersPage.tsx`、`components/UserFormDialog.tsx`。
- **数据库迁移、权限码、接口与路由鉴权变更**：
  - **数据库迁移**：新增创建 `sys_dept`（含 `parent_id_key` 生成列与 `uk_sys_dept_parent_name`）与 `sys_menu` 表的 Phinx 迁移；不改动 `sys_user` 表结构。
  - **新增权限码（11 个）**：`system:dept:{list,view,create,update,delete}`、`system:menu:{list,view,create,update,delete,sync}`。
  - **新增路由（13 条，均经 Webman 原生 `Route::setParams` 与 `{id:[1-9]\d*}` 显式注册）**：10 条部门/菜单 CRUD 路由、1 条 `GET /api/v1/system/menus/permission-options`（`system:menu:list`）、1 条 `POST /api/v1/system/menus/sync`（`system:menu:sync`，与命令行复用同一幂等同步服务支持后台一键同步菜单）、1 条 `GET /api/v1/system/depts/options`（仅要求登录态，返回启用态最小部门树供跨页面下拉选择）。部门/菜单树及选项接口显式定位为非分页接口，仍遵守 `{ code, msg, data }` + `X-Request-Id` 与稳定排序契约。
- **验收门禁**：涉及前后端共享认证载荷、管理员接口与权限码，需双端全量门禁（后端 `cs-check`/`analyse`/`test`/`test:integration`，前端 `typecheck`/`lint`/`test`/`build`）及 `openspec validate system-dept-menu --strict` 全部通过。
