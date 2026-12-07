# system/dept-management Specification

## Purpose

定义管理后台组织架构部门树的持久化物化路径与同父唯一约束、非分页树形与下拉选项查询、统一事务并发锁协议防成环与悬空引用、父子对称状态护栏、跨模块批量查询契约以及前端部门树管理交互行为。

## Requirements

### Requirement: 部门表物化路径与同父唯一约束及非分页树形/选项查询
系统 MUST 通过迁移维护 `sys_dept` 表（含 `id`、`parent_id` 可空与索引、`parent_id_key` 衍生列与 `(parent_id_key, name)` 数据库唯一索引确保含根部门在内的同父部门不重名、`ancestors` `VARCHAR(512)` 首尾斜杠路径如 `"/"` 或 `"/1/2/"` 与索引、`name`、`sort`、`status`、`remark`、`created_at`、`updated_at`），并提供非分页树接口 `GET /api/v1/system/depts`（`system:dept:list`，按 `sort ASC, id ASC` 输出）与仅需登录态的启用态最小选项树接口 `GET /api/v1/system/depts/options`。

#### Scenario: 查询完整部门树与按名称/状态筛选
- **WHEN** 具备 `system:dept:list` 权限的管理员请求 `GET /api/v1/system/depts`（不带参数或带 `name`/`status` 筛选条件）
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data }`（非分页数组，节点含 `id`、`parent_id`、`ancestors`、`name`、`sort`、`status`、`remark`、`created_at`/`updated_at` ISO 8601 与递归 `children`）及响应头 `X-Request-Id`
- **AND** 筛选命中的子节点自动保留祖先链路维持树结构完整，同级按 `sort ASC, id ASC` 稳定排序；无匹配记录时返回空数组 `[]`

#### Scenario: 已登录但无部门管理权限的用户获取启用态部门下拉选项树
- **WHEN** 已登录但未持有 `system:dept:list` 的管理员请求 `GET /api/v1/system/depts/options`
- **THEN** 系统返回 HTTP 200 与仅含启用态部门的脱敏最小树形选项（`id`、`parent_id`、`name`、`sort`、`children`，不含禁用部门与备注），使仅拥有用户管理等权限的账号仍可正常筛选与选择部门

#### Scenario: 非法筛选参数、未认证或缺少权限码被拒绝
- **WHEN** 列表请求传入非法 `status` 值（非 `0`/`1`），或未认证、缺少 `system:dept:list` 权限码
- **THEN** 参数非法返回 HTTP 422 及字段级 `errors`，未认证返回 HTTP 401，无权返回 HTTP 403，且均携带响应头 `X-Request-Id`

### Requirement: 部门详情、创建、编辑移动与并发防成环及路径长度约束
系统 MUST 提供 `GET /api/v1/system/depts/{id}`（`system:dept:view`）、`POST /api/v1/system/depts`（`system:dept:create`）与 `PUT /api/v1/system/depts/{id}`（`system:dept:update`）；校验 `name`（必填 1..64 且同父唯一）、`parent_id`（可选可空正整数）、`sort`（整数 0..99999，默认 0）、`status`（`0`/`1`，默认 1）、`remark`（<=255，默认 `""`），并在事务内按 `id ASC FOR UPDATE` 锁定部门树校验防成环、校验目标及全部受影响子孙 `ancestors` 不超过 512 字节并原子重算子树路径。

#### Scenario: 创建根部门或子部门自动计算物化路径并兜底同父唯一
- **WHEN** 具备 `system:dept:create` 权限的管理员创建 `parent_id = null` 的根部门或指定有效父部门的子部门
- **THEN** 根部门 `ancestors` 写入 `"/"`，子部门 `ancestors` 写入 `parent.ancestors . parent.id . "/"`，返回 HTTP 200 与规范化部门数据
- **AND** 同父（含同为根部门）重名或数据库唯一索引冲突返回 HTTP 409；父部门不存在、路径超 512 字节或字段非法返回 HTTP 422（不存在详情返回 HTTP 404）

#### Scenario: 移动部门父节点原子重算全部子孙物化路径并防御并发成环与路径超长
- **WHEN** 具备 `system:dept:update` 权限的管理员调整部门 `parent_id` 至合法非子孙节点，或双并发请求互相将 A 移至 B 下与 B 移至 A 下，或移动导致自身/任一子孙 `ancestors` 超过 512 字节
- **THEN** 合法移动在同一事务内原子更新节点与全部子孙 `ancestors`；目标为自身或子孙（含并发互移）被排他锁拦截返回 HTTP 409；路径超 512 字节返回 HTTP 422 且不截断写入

#### Scenario: 父子部门状态转换保持启用链对称不变量
- **WHEN** 尝试创建启用态子部门或将启用态部门移至禁用父部门下、将父部门为禁用态的子部门切换为启用（`1`），或将仍存在启用态子部门的父部门切换为禁用（`0`）
- **THEN** 系统在事务排他锁内拒绝所有破坏「启用态节点祖先必为启用态」不变量的操作并返回 HTTP 409 统一错误信封（在禁用父部门下创建或维护禁用态子部门允许通过）

### Requirement: 部门受保护硬删除与并发用户绑定协调协议
系统 MUST 提供需权限码 `system:dept:delete` 的 `DELETE /api/v1/system/depts/{id}` 接口，并与用户绑定及角色自定义部门绑定共享统一事务锁协议（`sys_dept → sys_role → sys_user → sys_rbac_meta`）：事务内按 `id ASC FOR UPDATE` 锁定 `sys_dept` 后检查目标不存在（HTTP 404）、存在子部门、存在角色自定义数据权限引用（`sys_role_dept`）或存在管理员归属（`sys_user`）时拒绝删除并返回 HTTP 409；部门树创建、编辑或删除事务提交时 MUST 原子递增全局 `rbac_version`。

#### Scenario: 删除无子部门且无用户归属的叶子部门成功
- **WHEN** 具备 `system:dept:delete` 权限的管理员删除既无子部门、无角色自定义数据权限引用又无管理员归属的部门
- **THEN** 系统永久删除该部门、原子递增 `rbac_version` 并返回 HTTP 200 与响应头 `X-Request-Id`

#### Scenario: 存在子部门、已有管理员归属或并发绑定该部门时禁止删除返回 HTTP 409
- **WHEN** 目标部门存在任意子部门、仍被 `sys_role_dept` 引用、已有管理员 `dept_id` 指向该部门，或与另一事务并发将该部门绑定给角色或管理员
- **THEN** 统一锁协议保证要么绑定先提交导致删除返回 HTTP 409、要么删除先提交导致绑定返回 HTTP 422，绝不产生悬空 `dept_id`

### Requirement: 部门停用与既有数据范围语义
部门停用 MUST 阻止新的用户归属，不撤销既有角色数据范围；CUSTOM 只包含精确 ID，范围查询保留本人。

#### Scenario: 部门禁用和 CUSTOM 精确集合的含义
- **WHEN** 已绑定的部门禁用，或角色 CUSTOM 仅包含父部门 A
- **THEN** 禁用阻止新的用户归属而不撤销既有部门范围；CUSTOM 只包含显式 A，不包含子树，查询始终保留本人

### Requirement: 跨模块部门批量查询与子树查询契约
`system` 模块 MUST 对外暴露显式 `DeptApi` 薄门面，提供按 ID 集合单次批量查询部门摘要（防 N+1）与按部门 ID 经物化路径前缀一次查询自身及全部子孙部门 ID 集合的能力，供后续数据权限与业务模块按单向依赖调用。

#### Scenario: 批量查询部门摘要与一次性解析部门子树 ID
- **WHEN** 调用方传入重复或含不存在 ID 的数组查询部门摘要，或传入某部门 ID 查询自身及子孙 ID 列表
- **THEN** 摘要查询去重并在单次 SQL 内返回以 `id` 为键的映射（空数组短路不查库）；子树查询通过 `ancestors` 前缀精确匹配返回 `[deptId, ...descendantIds]` 且不将 `/1/` 误匹配为 `/12/`

### Requirement: 前端部门树管理页面交互与缓存联动
前端 `system` 模块 MUST 提供 `/system/depts` 部门管理页面（基于标准 UI 原语与外层 `useMutation` + `Dialog` `preventClose` 防重模式），支持树形展开/收起展示、筛选、加载/空/错/无权态视图、按钮级权限显隐、新建根/子部门、编辑与移动父节点（自动禁用自身及子孙节点）及确认删除；写操作成功后 MUST 同步失效部门树、部门选项与用户列表缓存，并在变更当前登录用户所属部门时触发认证信息刷新。

#### Scenario: 部门树页面状态视图、权限显隐、防重提交与跨页缓存联动
- **WHEN** 管理员访问 `/system/depts` 执行筛选、新建子部门、编辑改名/移动或确认删除操作
- **THEN** 未授权按钮不渲染；筛选透传取消信号防竞态；编辑弹窗父部门选择器禁用自身及子孙；提交期间经 `useMutation` 锁定按钮并阻断 ESC/遮罩/关闭按钮防重复提交，422 字段回填、409 冲突提示清晰呈现
- **AND** 操作成功后展示非阻塞成功提示，自动失效部门列表、部门下拉选项与管理员列表缓存；若被修改部门为当前用户归属部门则同步触发 `refreshUser()` 更新顶栏/会话中的 `deptName`
