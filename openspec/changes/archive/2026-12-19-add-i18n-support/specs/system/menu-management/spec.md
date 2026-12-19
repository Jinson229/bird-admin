# system/menu-management Delta Specification

## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: 菜单表结构、非分页树形查询与已注册权限选项接口
系统 MUST 通过迁移维护 `sys_menu` 表（含 `id`、`parent_id` 可空与索引、`code` 唯一不可变幂等键、`type` `1目录/2菜单/3按钮`、`title`、`icon` 可空、`route_path` 可空、`permission_code` 可空与索引、`sort`、`visible`、`status`、`created_at`、`updated_at`），并提供非分页树接口 `GET /api/v1/system/menus`（`system:menu:list`，支持 `title`/`status`/`type` 筛选按 `sort ASC, id ASC` 输出，节点在保留原库 `title` 同时附带按当前语言解析的只读 `display_title` 且标题筛选同时匹配 `title` 与 `display_title`）与 `GET /api/v1/system/menus/permission-options`（`system:menu:list`，返回已注册模块权限码与归属模块列表）。

#### Scenario: 查询菜单树与已注册权限码下拉选项
- **WHEN** 具备 `system:menu:list` 权限的管理员请求 `GET /api/v1/system/menus` 或 `GET /api/v1/system/menus/permission-options`
- **THEN** 列表接口返回 HTTP 200、`{ code: 0, msg, data }`（非分页数组，含递归 `children`、原库 `title`、按当前语言解析的 `display_title`、布尔型 `visible` 与 ISO 8601 时间）与响应头 `X-Request-Id`；筛选命中的子节点自动保留祖先链路，按英文或中文关键词筛选均可命中对应 `display_title`/`title`，无匹配返回 `[]`
- **AND** 权限选项接口返回来自模块注册表的全部已声明权限码及归属模块清单，供界面下拉绑定

#### Scenario: 非法筛选参数、未认证或缺少权限码被拒绝
- **WHEN** 列表请求传入非法 `status` 或 `type`（非 `1`/`2`/`3`），或未认证、缺少 `system:menu:list` 权限码
- **THEN** 参数非法返回 HTTP 422 及字段级 `errors`，未认证返回 HTTP 401，无权返回 HTTP 403
