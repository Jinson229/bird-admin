# Design

## Context

本变更作为第二阶段（组织架构与 RBAC）的第一片垂直闭环（Change 2a），在 `system` 核心模块内落地组织部门树（`sys_dept`）、混合模式动态菜单树（`sys_menu`）、模块声明驱动的命令行自动生成/同步机制（`php webman system:sync-menus` 与 `system:init-defaults`）、管理员归属部门联调以及基于官方 `shadcn/ui`（Base UI）的多级动态侧边栏导航。动机与范围参见 `proposal.md`，外部行为契约参见 `specs/` 下 6 份规范文件。

当前代码基座已具备的接点与约束：
- 后端：`sys_user` 已预留可空 `dept_id` 及索引；`ModuleRegistry` 已支持 `routes`/`permissions`/`listeners`/`commands` 启动期校验；`webman` CLI 已支持 `db:*` 与模块级命令自动发现；Webman 原生 `Route::setParams()` + `{id:[1-9]\d*}`、`webman/validation` 场景与 `BaseTable` 静态无状态白名单写/排体系已成熟。
- 前端：已升级至官方 `shadcn/ui`（Base UI）+ `next-themes` + `Sonner` Toast；`frontend/src/components/ui/sidebar.tsx` 已内置 `SidebarMenuSub`/`SidebarMenuSubItem`/`SidebarMenuSubButton` 多级导航原语，`AdminLayout.tsx` 已具备 `Breadcrumb` 顶栏；现有表单/确认弹窗统一采用外层组件持有 `@tanstack/react-query` `useMutation`（`isPending` + `Dialog` `preventClose`）防重模式；ESLint 严格限定 `src/common/` 禁引 `src/modules/`、`src/app/` 仅引 `src/modules/index.ts`。

## Goals / Non-Goals

**Goals:**
- 通过 `module.php` 显式 `menus` 声明 + `ModuleRegistry` 启动期交叉校验 + `php webman system:sync-menus` / `system:init-defaults` 命令，实现全模块路由权限菜单自动生成与幂等同步，彻底消除人工手填路由与权限码。
- 通过 `sys_dept` 的首尾斜杠物化路径（`"/"` / `"/1/2/"`）、`parent_id_key` 唯一索引与 `sys_dept -> sys_user` 统一事务锁协议，预防双连接并发成环、悬空 `dept_id` 与父子状态破坏。
- 通过严格父子类型嵌套矩阵与提交前整树不变量校验，闭合模块校验、菜单同步、CRUD 与前端多级导航渲染规则。
- 为后续 Change 2b（`system-roles-datascope`：角色管理、5 档数据权限、`rbac_version`）和未来一键安装引导命令提供无返工主数据与可复用初始化服务。

**Non-Goals:**
- 不实现 `sys_role`、`sys_user_role`、`sys_role_menu`、`sys_role_dept` 表、角色 CRUD、5 档 DataScope 过滤或 `rbac_version`（归 Change 2b `system-roles-datascope`）。
- 不引入软删除 `deleted_at`、前端动态 `import` 字符串组件路径黑盒、ORM、`readonly` 或魔术方法代理。

## Decisions

### 1. 模块清单 `menus` 显式声明、严格类型矩阵与启动期交叉校验（`ModuleRegistry`）

- **`module.php` 新增可选 `menus` 结构**：
  ```php
  'menus' => [
      [
          'code' => 'system',             // 稳定全局唯一幂等键（^[a-z0-9._-]{2,64}$）
          'parent_code' => null,          // 上级菜单 code，null 为根节点
          'type' => 1,                    // 1=目录, 2=菜单, 3=按钮
          'title' => '系统管理',
          'icon' => 'Settings',           // 白名单 Lucide 图标名，可空（type=3 须 null）
          'route_path' => null,           // 仅 type=2 必填合法相对路径
          'permission_code' => null,      // type=1 须 null；type=2 可选；type=3 必填
          'sort' => 10,
          'visible' => true,              // type=3 固定归一化为 false
      ],
  ]
  ```
- **严格父子类型嵌套矩阵**（统一适用于 `ModuleRegistry`、`system:sync-menus`、`MenuService` CRUD 与前端表单）：

| 当前节点 `type` | 允许的父节点类型 | 允许的子节点类型 | `route_path` | `permission_code` | `icon` |
| --- | --- | --- | --- | --- | --- |
| `1`（`DIRECTORY` 目录） | `null` 或 `1`（目录） | `1`（目录）、`2`（菜单） | 必须 `null` | 必须 `null` | 可选白名单或 `null` |
| `2`（`MENU` 页面菜单） | `null` 或 `1`（目录） | 仅 `3`（按钮） | 必填单 `/` 相对路径 | 可选已注册权限码或 `null` | 可选白名单或 `null` |
| `3`（`BUTTON` 按钮） | 仅 `2`（页面菜单） | 无（不可作父节点） | 必须 `null` | 必填已注册权限码 | 必须 `null` |

- **启动期 `ModuleRegistry` 校验规则**（fail-fast 抛 `ModuleConfigException`）：
  1. `code` 格式合法且跨所有模块全局唯一；
  2. `parent_code` 若非 `null`，必须指向本模块（或 `requires` 中已声明依赖模块）内已声明的 `code`，且满足上述父子类型嵌套矩阵，整棵森林经 Kahn 拓扑排序确认无环；
  3. **路由与菜单权限码归属口径**：
     - `routes.php` 中通过 Webman 原生 `setParams(['permission' => ...])` 声明的权限码，MUST 已在**本模块自身** `module.php` 的 `permissions` 中声明（谁暴露接口谁声明权限码）；
     - `menus` 中声明的非空 `permission_code`，MUST 已在**本模块自身或其 `requires` 依赖模块**的 `permissions` 中声明（支持上层聚合模块菜单引用核心模块页面入口）。
- **聚合查询**：`ModuleRegistry::menus()` 按模块拓扑序 + 菜单父子拓扑序返回只读菜单声明列表；`ModuleRegistry::permissionOptions()` 返回 `list<array{code: string, module: string}>` 供 `GET /api/v1/system/menus/permission-options` 与 `MenuValidator` 权限码存在性校验共用。

### 2. 数据库表结构、`/` 物化路径、唯一性兜底与统一并发锁协议

- **Phinx 迁移**（`backend/database/migrations/*_create_sys_dept_and_sys_menu_tables.php`）：

| 表名 | 核心列与索引 |
| --- | --- |
| `sys_dept` | `id` (`BIGINT UNSIGNED PK`), `parent_id` (`BIGINT UNSIGNED NULL`, `idx_sys_dept_parent_id`), `parent_id_key` (`BIGINT UNSIGNED GENERATED ALWAYS AS (COALESCE(parent_id, 0)) STORED`), `ancestors` (`VARCHAR(512) NOT NULL DEFAULT '/'`, `idx_sys_dept_ancestors`), `name` (`VARCHAR(64) NOT NULL`), `sort` (`INT UNSIGNED NOT NULL DEFAULT 0`), `status` (`TINYINT UNSIGNED NOT NULL DEFAULT 1`, `idx_sys_dept_status`), `remark` (`VARCHAR(255) NOT NULL DEFAULT ''`), `created_at`, `updated_at`, `UNIQUE KEY uk_sys_dept_parent_name (parent_id_key, name)` |
| `sys_menu` | `id` (`BIGINT UNSIGNED PK`), `parent_id` (`BIGINT UNSIGNED NULL`, `idx_sys_menu_parent_id`), `code` (`VARCHAR(64) NOT NULL`, `uk_sys_menu_code`), `type` (`TINYINT UNSIGNED NOT NULL`, `idx_sys_menu_type`), `title` (`VARCHAR(64) NOT NULL`), `icon` (`VARCHAR(64) NULL`), `route_path` (`VARCHAR(128) NULL`), `permission_code` (`VARCHAR(128) NULL`, `idx_sys_menu_permission_code`), `sort` (`INT UNSIGNED NOT NULL DEFAULT 0`), `visible` (`TINYINT(1) NOT NULL DEFAULT 1`), `status` (`TINYINT UNSIGNED NOT NULL DEFAULT 1`, `idx_sys_menu_status`), `created_at`, `updated_at` |

- **数据库层同父唯一性与 `ancestors` 长度边界**：
  - `parent_id_key` 生成列将 `parent_id = NULL` 映射为 `0`，配合 `UNIQUE(parent_id_key, name)` 让根部门与子部门均由数据库唯一索引兜底同父不同名（不暴露至 `DEFAULT_COLUMNS`/`WRITABLE_COLUMNS`），唯一键冲突统一转 HTTP `409`；
  - `ancestors` 首尾斜杠格式（根为 `"/"`，子节点为 `"/1/"`、`"/1/2/"`）支持 B-Tree 前缀匹配 `ancestors LIKE CONCAT(target.ancestors, target.id, '/%')` 且零前缀歧义；创建或移动部门（含全部受影响子孙重算）前逐条校验 `strlen($newAncestors) <= 512`，超长拒绝写入返回 HTTP `422`（`errors.parent_id`）。
- **父子部门对称状态不变量（全局保持「启用态节点祖先必为启用态」）**：
  - 统一错误码分工：`parent_id` 不存在/格式非法返 **HTTP `422`**；业务状态冲突一律返 **HTTP `409`**；
  - 拒绝以下破坏不变量的操作（均返 HTTP `409`）：在禁用父部门下创建启用态子部门、将启用态部门移至禁用父部门下、将父部门为禁用态的子部门切换为启用（`1`）、将仍存在启用态子部门的父部门切换为禁用（`0`）；在禁用父部门下创建或维护禁用态子部门允许通过。
- **统一并发锁协议（`sys_dept` 先于 `sys_user`）**：
  - 为预防双连接并发互移成环、用户绑定与部门删除交错产生悬空 `dept_id` 以及常见锁顺序死锁，涉及 `sys_dept` 与 `sys_user.dept_id` 的全部写事务遵守统一加锁顺序 **`sys_dept` → `sys_user`**：
    1. `DeptService::create/update/delete`：事务内先按 `SELECT ... FROM sys_dept ORDER BY id ASC FOR UPDATE` 锁定部门树，再校验重名/防成环/路径长度/父子状态；删除时在持有部门排他锁的前提下再执行 `SELECT id FROM sys_user WHERE dept_id = ? LIMIT 1 FOR SHARE` 核验无管理员归属后才删除；
    2. `UserService::create`（当指定非空 `dept_id`）：事务内先 `SELECT id, status FROM sys_dept WHERE id = ? FOR SHARE` 核验存在（不存在返 `422`）且启用（禁用返 `409`），随后写入 `sys_user`；
    3. `UserService::update`（当 `dept_id` 变更为新的非空值）：事务内先对新 `dept_id` 执行 `SELECT id, status FROM sys_dept WHERE id = ? FOR SHARE` 核验存在（`422`）且启用（`409`），随后按既有锁顺序锁定 `sys_user`（及必要时超管行锁）完成更新；若本次未传 `dept_id`（保持原值）、传 `null`（清空）或传入与原值相同的 `dept_id`（即使原部门现已禁用），不阻止编辑其他资料。
- **静态无状态 Table 类与显式白名单**：
  - `DeptTable extends BaseTable`（零 `static` 属性；`lockAllForUpdate()`、`lockByIdForShare(int $id)`、`findDescendantIds(int $deptId)`、`findNamesByIds(array $ids)`、`normalizeRow()`）；
  - `MenuTable extends BaseTable`（零 `static` 属性；`lockAllForUpdate()`、`findByCode(string $code)`、`findAllOrderedForNavigation()`、`normalizeRow()`）；
  - `enum/MenuType.php`（backed `int`：`DIRECTORY = 1`, `MENU = 2`, `BUTTON = 3`）；
  - `api/DeptApi.php`：显式具名 `findByIds(array $ids)` 与 `getDescendantIds(int $deptId)` 直接委托 `DeptService`。

### 3. 菜单同步、不可变 `code` 与提交前整树结构校验

- **菜单 CRUD 完整字段规格与不可变 `code`**：
  - `code`：创建必填 `^[a-z0-9._-]{2,64}$` 全局唯一（冲突返 `409`）；**编辑不可修改**（提交与原值不同的 `code` 返 `422`）；
  - `title`（必填 1..64）、`type`（必填 `1`/`2`/`3`）、`parent_id`（可选可空正整数）、`sort`（整数 0..99999，默认 0）、`visible`（布尔默认 `true`，`type=3` 归一化为 `false`）、`status`（`0`/`1`，默认 `1`）；
  - `icon`：可选可空且须属于前后端共享白名单（拒绝空串 `""`；`type=3` 须 `null`）；
  - `permission_code`：须符合第 1 节类型矩阵，非空时校验格式且 **MUST 存在于 `ModuleRegistry::instance()->permissions()`**（未注册权限码返 `422`）；
  - 删除：无子节点时允许删除（含模块同步节点，后续再次执行 `system:sync-menus` 会自动按模块清单重建恢复；运维若希望长期隐藏应关闭 `visible` 或禁用 `status = 0`）。
- **提交前整树结构不变量校验（`MenuService::assertTreeInvariants(array $rowsById)`）**：
  - 在 `MenuService::create/update` 与 `SystemDefaultsInitializer::syncModuleMenus()` 的事务内（持有 `sys_menu ORDER BY id ASC FOR UPDATE` 排他锁）于提交前对**完整 `sys_menu` 行集（含手工新增节点）**执行统一校验：
    1. 所有非空 `parent_id` 指向有效节点；
    2. 森林无环；
    3. 所有父子关系满足第 1 节类型嵌套矩阵（例如修改节点 `type` 为 `BUTTON` 但下挂手工子节点直接拦截！）；
  - CRUD 场景下类型不兼容返 `422`、自指/子孙成环返 `409`；`system:sync-menus` 场景下抛明确冲突异常（含冲突节点 `code`/`id` 与原因），事务整批回滚且命令返回非零退出码。
- **命令行自动生成与幂等同步**（`SystemDefaultsInitializer` + `SyncMenusCommand` + `InitDefaultsCommand`）：
  - `syncModuleMenus(bool $resetDisplayMeta = false): array{created: int, updated: int, skipped: int}`：
    - 缺失 `code` → 自动按父子拓扑插入（支持重建已删除模块菜单）；
    - 已有 `code` 且 `$resetDisplayMeta === false` → 仅当 `type`/`route_path`/`permission_code` 变化时更新（保留运维自定义的 `title`/`icon`/`sort`/`visible`/`status`/`parent_id`）；
    - 已有 `code` 且 `$resetDisplayMeta === true`（`--reset`）→ 同步重置 `parent_id`/`type`/`title`/`icon`/`route_path`/`permission_code`/`sort`/`visible` **及 `status = 1`** 回模块清单默认值；
    - 变更写入后、事务提交前调用 `MenuService::assertTreeInvariants()` 校验全树。
  - `ensureDefaultRootDept(string $rootName = '总公司')`：事务锁内检测是否已存在任意根部门，无则创建 `ancestors = '/'` 默认根部门，有则幂等跳过。

### 4. 路由表（含非分页树接口定位）、导航树截断裁剪与用户联调

- **非分页接口定位**：`GET /api/v1/system/depts`、`GET /api/v1/system/depts/options`、`GET /api/v1/system/menus` 与 `GET /api/v1/system/menus/permission-options` 为全量树形/选项元数据接口，不采用分页信封，仍遵守 `{ code, msg, data }`、`X-Request-Id` 与稳定排序（`sort ASC, id ASC`）；`GET /api/v1/system/users` 维持完整分页 422 契约。
- **新增 13 条显式路由**（`backend/app/module/system/routes.php`，Webman 原生 `Route::setParams` + `{id:[1-9]\d*}`）：
  - 部门（6 条）：`GET /api/v1/system/depts/options`（仅需认证，无特定权限码，返回启用态最小树 `{ id, parent_id, name, sort, children }` 解耦用户管理页权限依赖）、`GET /api/v1/system/depts`（`system:dept:list`）、`GET/PUT/DELETE /api/v1/system/depts/{id:[1-9]\d*}`（`view`/`update`/`delete`）、`POST /api/v1/system/depts`（`create`）。
  - 菜单（7 条）：`GET /api/v1/system/menus/permission-options`（`system:menu:list`）、`POST /api/v1/system/menus/sync`（`system:menu:sync`，可选 `{ reset?: boolean }` 复用 `SystemDefaultsInitializer::syncModuleMenus()`）、`GET /api/v1/system/menus`（`system:menu:list`）、`GET/PUT/DELETE /api/v1/system/menus/{id:[1-9]\d*}`（`view`/`update`/`delete`）、`POST /api/v1/system/menus`（`create`）。
- **导航菜单树自顶向下截断 + 自底向上剪枝算法**（`MenuService::buildNavigationTree(AuthContext $auth)`）：
  1. 一次加载全部 `sys_menu` 中 `type IN (1, 2)` 节点并按 `parent_id` 建立父子邻接表（每层按 `sort ASC, id ASC` 排序）；
  2. **自顶向下**从根节点（`parent_id === null`）递归遍历：
     - 若当前节点 `status !== 1` 或 `visible !== 1` → **直接截断丢弃整棵子树**（子节点绝不提升暴露）；
     - 若当前节点为 `MENU (2)` → 仅当 `$auth->isSuperAdmin()`、`permission_code === null` 或 `$auth->hasPermission($permissionCode)` 时保留，输出固定完整节点结构 `{ id, code, type, title, icon, route_path, permission_code, sort, children: [] }`；
     - 若当前节点为 `DIRECTORY (1)` → 递归构建可见 `children`，仅当 `children` 非空时保留该目录节点，否则裁剪空壳目录！
  3. `AuthService::login()` 与 `AuthService::me()` 复用同一组装方法输出一致的 `menus` 与 `dept_name`。
- **前后端路由权限一致性**：后端 `system/module.php` 声明的每个 `type=2` 菜单的 `route_path` 与 `permission_code` 与前端 `system/routes.tsx` 一对一对应，并纳入契约单测防止漂移。

### 5. 前端多级动态导航、`refreshUser()` 并发保护与页面交互设计

- **官方 `shadcn/ui`（Base UI）组件复用与补充**：
  - 直接复用已安装的 `Sidebar`（`SidebarMenuSub`/`SidebarMenuSubItem`/`SidebarMenuSubButton`）、`Breadcrumb`、`Table`、`Dialog`、`AlertDialog`、`Select`、`Field`、`Badge`、`DropdownMenu`、`Sonner`；
  - 通过官方 CLI（`pnpm dlx shadcn@latest add collapsible switch`）补充纯展示原语；所有表单与确认弹窗沿用现有外层组件持有 **`@tanstack/react-query` `useMutation`**（`isPending` 锁定提交按钮与 `Dialog` `preventClose`）的统一防重提交模式。
- **白名单图标映射**：在 `frontend/src/common/module/iconMap.ts` 定义显式静态常量 `MENU_ICON_MAP` 与 `MENU_ICON_NAMES`（前后端一致），未知图标名安全回退 `FolderKanban`。
- **`AuthProvider` 强类型映射与 `refreshUser()` 并发/异常保护**：
  - `AuthUser` 定义 `deptName?: string | null` 与 `menus?: readonly AuthMenuNode[]`；`mapBackendAuthUser()` 精确区分 `raw.menus !== undefined`（映射为 `readonly AuthMenuNode[]`，包含空数组 `[]`）与 `raw.menus === undefined`（保留 `undefined`）；
  - 新增 `refreshUser(): Promise<AuthUser>`，引入单调递增 `refreshSeqRef` 配合 `sessionEpochRef`：
    - 仅接受与当前 `sessionEpoch` 及最新 `refreshSeq` 均匹配的响应，丢弃同会话乱序旧响应与跨会话迟到响应；
    - 遇 `HTTP 401`（`ApiAuthError`）立即清理本地令牌与会话态触发跳转 `/login`；
    - 遇网络错误或 `HTTP 5xx` 保留当前已认证状态与本地令牌不误踢下线，并将错误抛给调用方展示非阻塞告警 Toast（如「菜单已保存，但刷新侧边栏失败，请手动刷新页面」）。
- **`AdminLayout` 精确空菜单语义与多级导航/面包屑**：
  - 当 `user?.menus !== undefined`：严格渲染 `user.menus`（若为空数组 `[]`，仅显示「控制台」，**不回退静态菜单**）；仅当 `user?.menus === undefined`（向后兼容旧静态壳层测试）时回退 `registry.getAccessibleMenus(hasPermission)`；
  - 对 `DIRECTORY (1)` 使用 `Collapsible` + `SidebarMenuButton` + `SidebarMenuSub` 递归展开，对 `MENU (2)` 渲染 `<Link>`；顶栏 `Breadcrumb` 通过 `findMenuBreadcrumbTrail(menus, pathname)` 展示「控制台 > 父目录 > 当前页」。
- **前端 `system` 模块页面与缓存联动**：
  - `DeptsPage` + `DeptFormDialog`：操作成功后同步 `invalidateQueries` 刷新 `['system', 'depts']`、`['system', 'depts', 'options']`、`['system', 'users']`；若变更部门等于 `user?.deptId` 则调用 `refreshUser()`（失败给非阻塞告警）。
  - `MenusPage` + `MenuFormDialog`：消费 `GET /api/v1/system/menus/permission-options` 与 `ModuleRegistry` 已注册受保护路由列表（`type=2` 支持从已注册路由下拉选择并自动联动推荐权限码，未注册路径给出明确校验/提示；按第 1 节类型矩阵联动字段与父节点选项；编辑禁改 `code`）；保存成功后刷新菜单树并调用 `refreshUser()`（刷新失败保留已保存结果并弹非阻塞告警）。
  - `UsersPage` + `UserFormDialog`：消费 `GET /api/v1/system/depts/options`（不依赖 `system:dept:list`）；编辑原属已禁用部门的用户时保留当前部门只读展示项（标注「已禁用」），允许在不改动 `dept_id` 时直接保存其他资料或切换/清空部门。

## Risks / Trade-offs

- **[锁部门树/菜单树与用户绑定共享锁的吞吐]** → 部门与菜单属于低频写、高频读的配置主数据，仅写操作短时持锁，且用户绑定对 `sys_dept` 仅加 `FOR SHARE` 共享锁允许多个用户并发绑定同一部门、仅与部门修改/删除互斥，在一致性与并发度间取得最佳平衡。
- **[模块升级调整节点 `type` 与已有手工子节点冲突]** → 提交前整树不变量校验会阻断并整批回滚，明确输出冲突节点 `code`/`id`，提示运维先迁移或清理手工子节点后再同步，防止静默生成非法树。
- **[已删除模块菜单再次同步自动恢复]** → `system:sync-menus` 以模块清单为期望状态重建缺失 `code`；在文档与界面提示中明确「隐藏菜单请改 `visible` 或停用 `status`，删除仅用于移除不需要的叶子节点」。

## Migration Plan

1. **数据库迁移**：执行 `php backend/webman db:migrate` 创建 `sys_dept`（含 `parent_id_key` 唯一索引）与 `sys_menu` 表。
2. **命令行初始化默认组织与全模块菜单**：执行 `php backend/webman system:init-defaults` 自动生成默认根部门并同步 `system` 模块全部目录、页面菜单与按钮权限项（幂等可重复执行）。
3. **验证上线**：重载/重启 Webman Worker，验证超级管理员登录与 `/api/v1/auth/me` 返回完整多级 `menus` 树，前端侧边栏正确展示「系统管理 -> 管理员管理 / 部门管理 / 菜单管理」及多级面包屑。
4. **回滚策略**：切回代码并重载 Webman Worker；默认保留 `sys_dept` 与 `sys_menu` 数据表，仅在显式确认清理且已备份前提下通过 `php backend/webman db:rollback -t <previous_version>` 回滚对应迁移。
