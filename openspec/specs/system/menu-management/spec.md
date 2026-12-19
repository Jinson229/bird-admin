# system/menu-management Specification

## Purpose

定义管理后台混合模式菜单权限树的持久化结构、严格父子类型嵌套矩阵、基于模块清单的命令行自动生成与幂等同步机制、菜单树增改删与提交前整树结构校验、已注册权限码选项查询契约以及前端菜单管理交互行为。

## Requirements

### Requirement: 菜单表结构、非分页树形查询与已注册权限选项接口
系统 MUST 通过迁移维护 `sys_menu` 表（含 `id`、`parent_id` 可空与索引、`code` 唯一不可变幂等键、`type` `1目录/2菜单/3按钮`、`title`、`icon` 可空、`route_path` 可空、`permission_code` 可空与索引、`sort`、`visible`、`status`、`created_at`、`updated_at`），并提供非分页树接口 `GET /api/v1/system/menus`（`system:menu:list`，支持 `title`/`status`/`type` 筛选按 `sort ASC, id ASC` 输出，节点在保留原库 `title` 同时附带按当前语言解析的只读 `display_title` 且标题筛选同时匹配 `title` 与 `display_title`）与 `GET /api/v1/system/menus/permission-options`（`system:menu:list`，返回已注册模块权限码与归属模块列表）。

#### Scenario: 查询菜单树与已注册权限码下拉选项
- **WHEN** 具备 `system:menu:list` 权限的管理员请求 `GET /api/v1/system/menus` 或 `GET /api/v1/system/menus/permission-options`
- **THEN** 列表接口返回 HTTP 200、`{ code: 0, msg, data }`（非分页数组，含递归 `children`、原库 `title`、按当前语言解析的 `display_title`、布尔型 `visible` 与 ISO 8601 时间）与响应头 `X-Request-Id`；筛选命中的子节点自动保留祖先链路，按英文或中文关键词筛选均可命中对应 `display_title`/`title`，无匹配返回 `[]`
- **AND** 权限选项接口返回来自模块注册表的全部已声明权限码及归属模块清单，供界面下拉绑定

#### Scenario: 非法筛选参数、未认证或缺少权限码被拒绝
- **WHEN** 列表请求传入非法 `status` 或 `type`（非 `1`/`2`/`3`），或未认证、缺少 `system:menu:list` 权限码
- **THEN** 参数非法返回 HTTP 422 及字段级 `errors`，未认证返回 HTTP 401，无权返回 HTTP 403

### Requirement: 命令行与管理后台一键自动生成/同步全模块路由权限菜单及默认根部门
`system` 模块 MUST 同时通过控制台命令（`php webman system:sync-menus [--reset]` 与 `php webman system:init-defaults`）及受控后台接口 `POST /api/v1/system/menus/sync`（权限码 `system:menu:sync`，可选布尔参数 `reset`，默认 `false`）复用同一无状态同步服务，从模块注册表聚合全部模块显式 `menus` 声明并幂等同步至 `sys_menu`；提交前 MUST 对含手工节点在内的完整菜单树执行结构不变量校验，冲突则整批回滚。

#### Scenario: 首次执行或重建已删模块菜单时自动生成完整菜单树与默认根部门
- **WHEN** 在空表、新增模块或已删除某模块声明菜单 `code` 后执行 `php webman system:init-defaults`、`php webman system:sync-menus`，或具备 `system:menu:sync` 权限的管理员调用 `POST /api/v1/system/menus/sync`
- **THEN** 系统按父子拓扑自动插入缺失的目录、菜单与按钮节点并返回精确统计 `{ created, updated, skipped }`（CLI 返回退出码 `0`、`system:init-defaults` 同步确保默认根部门存在；HTTP 接口返回 HTTP 200 与响应头 `X-Request-Id`）

#### Scenario: 重复执行同步默认保留运维自定义展示属性仅同步技术契约字段
- **WHEN** 运维在后台修改了某已同步菜单的 `title`、`icon`、`sort`、`visible`、`status` 或合法 `parent_id` 后再次运行 `php webman system:sync-menus`（不带 `--reset`）或调用 `POST /api/v1/system/menus/sync`（`reset: false` 或未传）
- **THEN** 已有 `code` 记录保留用户自定义的展示属性与层级不被覆盖，仅同步代码侧的技术绑定字段（`type`、`route_path`、`permission_code`）；新增 `code` 增量插入

#### Scenario: 显式开启重置模式将展示属性、层级与启用状态重置回模块清单默认值
- **WHEN** 运维执行 `php webman system:sync-menus --reset` 或调用 `POST /api/v1/system/menus/sync` 传入 `{ reset: true }`
- **THEN** 所有在模块清单中声明的 `code` 记录的 `parent_id`、`type`、`title`、`icon`、`route_path`、`permission_code`、`sort`、`visible` 及 `status = 1` 均重置为模块清单默认值

#### Scenario: 同步后破坏整树父子类型不变量或参数非法时安全拒绝并整批回滚
- **WHEN** 同步导致节点类型与已有子节点（含运维手工子节点）不兼容，或 `POST /api/v1/system/menus/sync` 传入非布尔 `reset` 或缺少 `system:menu:sync` 权限
- **THEN** 整批事务回滚不留半成品，CLI 输出冲突节点 `code`/`id` 与原因并返回非零退出码；HTTP 接口按规范返回 422（参数/类型冲突）、409（成环）、401 或 403 统一错误信封

### Requirement: 菜单详情、创建、编辑移动与受保护硬删除
系统 MUST 提供 `GET /api/v1/system/menus/{id}`（`system:menu:view`）、`POST /api/v1/system/menus`（`system:menu:create`）、`PUT /api/v1/system/menus/{id}`（`system:menu:update`）与 `DELETE /api/v1/system/menus/{id}`（`system:menu:delete`），强制完整字段规则、不可变 `code`、已注册权限码校验、严格父子类型嵌套矩阵与提交前整树结构校验，以统一锁序防御并发成环、有子菜单或仍被角色授权（`sys_role_menu`）引用时禁止删除（HTTP 409），并在所有菜单变更与同步事务内原子递增全局 `rbac_version`。

#### Scenario: 按完整字段规格与严格父子类型矩阵校验创建与编辑菜单
- **WHEN** 提交创建或编辑菜单请求（`code` 创建必填 `^[a-z0-9._-]{2,64}$` 唯一且编辑不可变更、`title` 1..64、`sort` 0..99999 默认 0、`visible` 布尔默认 `true` 且按钮归一化 `false`、`status` `0`/`1` 默认 `1`、`icon` 为白名单名或 `null`；目录 `type=1` 须 `route_path=null` 与 `permission_code=null` 且仅挂目录/菜单；页面菜单 `type=2` 必填单 `/` 站内 `route_path`、可选已注册 `permission_code` 且仅挂按钮；按钮 `type=3` 必填已注册 `permission_code`、`route_path=null`、`icon=null` 且父节点必为页面菜单）
- **THEN** 合法参数写入成功、原子递增 `rbac_version` 并返回 HTTP 200（`code` 重复返回 HTTP 409，不存在详情返回 HTTP 404）
- **AND** 编辑修改已有 `code`、引用未注册 `permission_code`、传入非白名单 `icon` 或空串、违反父子类型矩阵（含修改已有子节点节点为不兼容类型）、缺少必填项或字段越界均返回 HTTP 422 及字段级 `errors`

#### Scenario: 移动菜单父节点防并发成环及有子菜单禁止删除
- **WHEN** 尝试将菜单父节点设为自身或自身子孙（含双连接并发互移），或请求删除仍含子菜单或仍被 `sys_role_menu` 引用的节点（含并发角色绑定该菜单）
- **THEN** 事务锁协议拦截违规移动与删除并返回 HTTP 409 统一错误信封（无子节点且无角色引用的叶子节点可成功删除并递增 `rbac_version`）

#### Scenario: 普通菜单管理员无法修改授权拓扑提权
- **WHEN** 非超管创建、删除、同步菜单，或编辑 permission_code/status/parent_id/type/route_path
- **THEN** Service 返回 403；仅展示字段 title/icon/sort/visible 编辑可通过原 menu:update 权限执行；超管仍须通过字段及树结构校验

### Requirement: 前端菜单树管理页面交互与路由权限联动
前端 `system` 模块 MUST 提供 `/system/menus` 菜单管理页面（基于标准 UI 原语与外层 `useMutation` + `Dialog` `preventClose` 防重模式），支持目录/菜单/按钮树形展示与筛选、加载/空/错/无权态视图、按钮级权限显隐（含受 `system:menu:sync` 控制的「一键同步菜单」入口及可选重置开关确认弹窗）、按节点类型严格联动字段与父节点可选范围、消费 `permission-options` 与前端模块注册表路由列表联动下拉选择，以及保存/同步后刷新认证导航树与刷新失败非阻塞降级提示。

#### Scenario: 菜单管理页类型联动表单、路由/权限下拉选择、一键同步、防重提交与导航同步
- **WHEN** 管理员访问 `/system/menus` 执行筛选、点击「一键同步菜单」（默认保留展示或勾选重置开关）、新建/编辑目录、菜单或按钮节点或删除叶子节点
- **THEN** 未授权操作按钮（含无 `system:menu:sync` 时的同步按钮）不渲染；表单按 `type` 严格联动字段与父节点白名单（目录/菜单仅可选根节点或目录，按钮仅可选页面菜单，编辑时禁用自身及子孙，禁止改写 `code`）；页面菜单可从已注册前端路由下拉选择并自动联动推荐权限码，权限码消费 `permission-options` 下拉选择
- **AND** 提交与同步期间经 `useMutation` 锁定按钮与弹窗关闭入口，422 字段回填、409/同步冲突提示清晰呈现；保存或同步成功后刷新菜单树并调用 `refreshUser()` 同步侧边栏（同步成功提示精确 `created/updated/skipped` 统计；若 `refreshUser()` 因网络或 5xx 失败，仍保留已保存/已同步状态并弹出非阻塞告警提示手动刷新）

### Requirement: 内置菜单按标识键动态翻译与自定义标题保留
系统 MUST 在不修改 `sys_menu` 表结构的前提下，由后端按当前请求语言解析内置菜单的展示标题：当菜单 `code` 属于模块清单声明的内置菜单且其数据库 `title` 未被运维手工改写（仍等于模块清单默认标题）时，按当前语言包返回对应译文；若运维已手工修改其 `title` 或节点为自定义新增菜单，则保留原数据库 `title` 输出。认证导航树节点 MUST 同时附带只读布尔字段 `is_custom_title` 以区分手工改名/自定义标题（`true`）与内置默认标题（`false`）。

#### Scenario: 未手工改名的内置菜单在导航树与管理接口按请求语言输出译文
- **WHEN** 管理员携带 `Accept-Language: en-US` 请求 `/api/v1/auth/me`、`/api/v1/auth/login` 或 `GET /api/v1/system/menus`
- **THEN** 认证导航树 `user.menus` 中未改名内置菜单的 `title` 输出对应英文译文（如 `System`、`Administrators`）且 `is_custom_title` 为 `false`
- **AND** `GET /api/v1/system/menus` 与 `GET /api/v1/system/menus/{id}` 保留 `title` 为数据库原始值，同时提供 `display_title` 输出英文译文

#### Scenario: 运维手工改名内置菜单或新增自定义菜单保留原始标题
- **WHEN** 运维将内置菜单 `system.users` 的 `title` 编辑为「人员中心」，或手工新建自定义菜单 `custom.reports`（标题「经营报表」），随后在英文模式下查询导航树或菜单管理列表
- **THEN** 导航树 `title` 与菜单管理 `display_title` 均原样输出「人员中心」与「经营报表」，导航节点 `is_custom_title` 为 `true`，不被默认英文语言包覆盖
- **AND** 菜单管理页面编辑表单始终绑定并提交数据库原值 `title`，切换语言编辑其他字段（如 `sort`）不会将英文译文误写回数据库
