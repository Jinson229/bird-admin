# Spec Delta

## MODIFIED Requirements

### Requirement: 管理员分页列表查询、筛选与稳定排序
系统 MUST 提供需权限码 `system:user:list` 的 `GET /api/v1/system/users` 分页接口，支持 `username` 与 `nickname`（转义 SQL 通配符后的模糊包含匹配）、`status`（精确匹配 `0`/`1`）及 `dept_id`（默认按物化路径包含子孙部门，支持 `include_children=0` 仅查本部门）筛选与白名单字段（`id`、`username`、`status`、`last_login_at`、`created_at`）排序，批量补齐 `dept_name`（防 N+1）并返回统一分页契约 `{ items, total, page, page_size }` 与响应头 `X-Request-Id`。

#### Scenario: 默认分页、脱敏序列化与稳定排序查询管理员列表
- **WHEN** 具备 `system:user:list` 权限的管理员未传分页参数请求 `GET /api/v1/system/users`，或传入合法筛选条件与白名单 `sort_by`/`sort_dir`
- **THEN** 系统返回 HTTP 200 与 `{ code: 0, msg, data: { items, total, page: 1, page_size: 20 } }` 及响应头 `X-Request-Id`
- **AND** 排序追加主键 `id` 次级兜底防翻页漂移，每条记录不含 `password_hash`，`is_super_admin` 为布尔值，包含 `dept_id` 与批量装配的 `dept_name`（无部门显式 `null`），`last_login_at`/`created_at`/`updated_at` 格式化为带 `+08:00` 的 ISO 8601

#### Scenario: 按部门筛选支持默认包含子孙部门或仅查本部门
- **WHEN** 请求传入合法正整数 `dept_id`（默认包含子树，或传入 `include_children=0` 仅查直属本部门）
- **THEN** 系统依据 `sys_dept.ancestors` 一次解析目标子树部门 ID 集合并筛选对应管理员；非法 `dept_id`（如 `0`、`"abc"`）或非法 `include_children` 返回 HTTP 422

#### Scenario: 筛选条件含通配符或无匹配记录时安全返回结果
- **WHEN** 传入包含 `%`、`_` 的 `username`/`nickname` 关键字或未命中任何记录的筛选条件
- **THEN** 通配符按字面字符转义匹配不扩大查询范围，无匹配时返回 HTTP 200 与 `{ items: [], total: 0, page, page_size }`

#### Scenario: 分页或排序参数越界与非法返回 HTTP 422
- **WHEN** 请求传入 `page_size > 100`、`page_size < 1`、`page < 1`、非整数分页参数（如 `"abc"`、`"1.5"`）或不在白名单内的 `sort_by`/`sort_dir`
- **THEN** 系统返回 HTTP 422、字段级 `errors` 明细及响应头 `X-Request-Id`

#### Scenario: 未认证或缺少列表权限码被拒绝
- **WHEN** 未携带有效令牌或缺少 `system:user:list` 权限码的请求访问 `GET /api/v1/system/users`
- **THEN** 未认证返回 HTTP 401，已认证无权返回 HTTP 403，且均携带响应头 `X-Request-Id`

### Requirement: 管理员详情查询与创建
系统 MUST 提供 `GET /api/v1/system/users/{id}`（`system:user:view`）与 `POST /api/v1/system/users`（`system:user:create`）；创建校验 `username`（`^[A-Za-z0-9_-]{3,64}$`，入库前 `trim` 并转小写且唯一）、`password`（8..64 位）、`nickname`（1..64 字符）、可选可空 `dept_id`（事务锁内先锁定目标部门验证存在且启用，与部门删除共享锁协议）、`email`（<=128 合法邮箱，拒空串）、`phone`（`^[0-9+\-\s]{6,32}$`，拒空串）、`remark`（<=255，默认 `""`）与 `status`（`0`/`1`）。

#### Scenario: 查询存在的管理员详情成功
- **WHEN** 具备 `system:user:view` 权限的管理员请求 `GET /api/v1/system/users/{id}` 且目标存在
- **THEN** 系统返回 HTTP 200、脱敏且完成 ISO 8601、类型规范化及 `dept_name` 补齐的完整管理员资料与响应头 `X-Request-Id`

#### Scenario: 查询不存在的管理员返回 HTTP 404
- **WHEN** 请求不存在的管理员 ID
- **THEN** 系统返回 HTTP 404 统一错误信封及响应头 `X-Request-Id`

#### Scenario: 创建管理员成功并强制白名单写入
- **WHEN** 具备 `system:user:create` 权限的管理员提交合法创建参数（可选指定启用态 `dept_id` 或留空 `null`，即使请求体夹带 `is_super_admin: true` 等非白名单字段）
- **THEN** 系统在事务内先对目标部门加共享锁核验启用态、仅写入可写白名单字段并将 `username` 规范化为小写后以哈希存储密码，创建 `is_super_admin = false`、`session_version = 1` 的普通管理员并返回 HTTP 200 与对应 `dept_name`

#### Scenario: 用户名冲突或参数非法分别返回 HTTP 409 与 HTTP 422
- **WHEN** 创建时规范化后的 `username` 已存在（含大小写变体或并发撞唯一索引）或所选 `dept_id` 对应部门为禁用态，或必填项缺失、`dept_id` 不存在/格式非法、`email`/`phone` 传入空字符串 `""` 或格式非法、密码不足 8 位、`remark` 超过 255 字符
- **THEN** 用户名冲突或绑定禁用部门返回 HTTP 409 统一错误信封，字段校验失败或目标部门不存在返回 HTTP 422 与字段级 `errors` 明细

### Requirement: 管理员编辑、重置密码、强制下线与受保护硬删
系统 MUST 提供编辑（`PUT /api/v1/system/users/{id}`，`system:user:update`，校验必填 `nickname` 1..64 与 `status` 0/1、可选可空 `dept_id` 未传保持原值/传 `null` 清空/变更至新非空部门时锁检存在且启用/保留原已禁用部门不变时允许保存其他资料、`email`/`phone` 拒空串、`remark` <=255）、重置密码（`PUT /api/v1/system/users/{id}/password`，`system:user:reset-password`）、强制下线（`POST /api/v1/system/users/{id}/kick`，`system:user:kick`）与硬删（`DELETE /api/v1/system/users/{id}`，`system:user:delete`）。

#### Scenario: 编辑资料与禁用账号并强一致吊销全部会话
- **WHEN** 具备 `system:user:update` 权限的管理员更新目标账号资料、未传 `dept_id`（保持原值）、传 `dept_id: null`（清空归属）、更换至新 `dept_id` 或将 `status` 切换为禁用（`0`）
- **THEN** 系统仅更新可写字段并返回含最新 `dept_name` 的规范化脱敏资料（更换至不存在部门返 HTTP 422，更换至禁用部门返 HTTP 409；原部门已被禁用但本次未改动 `dept_id` 时允许成功保存其他资料）
- **AND** 若切换为禁用状态，系统在事务内递增 `session_version` 并在响应前同步清理目标账号全部活跃令牌与权限缓存，使目标后续请求立即返回 HTTP 401

#### Scenario: 重置密码、强制下线或硬删除立即失效目标全部会话
- **WHEN** 具备对应权限的管理员为目标账号重置合法 `new_password`、触发强制下线或删除另一名普通管理员
- **THEN** 系统在数据库事务内更新密码哈希并递增 `session_version`（或删除记录），事务提交后同步清理全部活跃令牌与权限缓存并返回 HTTP 200

#### Scenario: 数据库已提交但同步会话清理遇存储故障返回 HTTP 503
- **WHEN** 禁用、重置密码、强制下线或删除已在数据库提交，但随后的同步 Redis 会话清理因存储不可用失败
- **THEN** 系统记录含 `X-Request-Id` 的错误日志并返回 HTTP 503 统一错误信封（不静默返回 HTTP 200），且存储恢复后因 `session_version` 已变化或记录已删除，旧令牌无法复活

#### Scenario: 缺少对应操作权限码返回 HTTP 403
- **WHEN** 已认证用户未持有对应接口权限码发起编辑、重置密码、强制下线或删除操作
- **THEN** 系统拒绝执行并返回 HTTP 403 统一错误信封及响应头 `X-Request-Id`

### Requirement: 前端登录页与管理员管理交互体验
前端 `system` 模块 MUST 基于标准管理后台组件范式提供独立的登录页面、修改个人密码弹窗（经模块装配入口注入后台账号菜单）以及管理员账号管理页面（消费 `/api/v1/system/depts/options` 提供部门树筛选、所属部门列与新建/编辑部门选择，保留已禁用原部门展示项），完整覆盖加载/空/错/无权态、按权限码过滤行级操作菜单与新建入口、Schema 校验与 422 字段回填、竞态保护与 `useMutation` 防重提交锁定。

#### Scenario: 登录页校验、错误提示、防重提交与安全回跳
- **WHEN** 用户在 `/login` 输入账号密码并提交登录表单
- **THEN** 提交过程中按钮锁定防重复提交；登录成功后经显式映射保存会话并跳转回安全相对 `redirect` 路径（无或非法则进入首页）；密码错误 401、限流 429、服务不可用 503 或 422 字段校验错误在表单内明确提示

#### Scenario: 管理员列表呈现完整状态与请求竞态保护
- **WHEN** 管理员访问 `/system/users` 并在加载中、无筛选结果、接口报错或快速连续切换部门/关键词筛选条件、排序与页码时
- **THEN** 界面分别正确展示标准加载态、空态、可重试错误态，筛选与排序控件正确显示中文标签与所属部门信息，分页控件正确翻页；后发出的查询取消或覆盖过期查询响应，避免旧数据覆盖新结果

#### Scenario: 按钮级权限控制与高危操作防重确认
- **WHEN** 当前用户仅具备部分权限或通过行级操作菜单触发编辑（含选择启用部门、清空部门或保留已禁用原部门保存其他字段）、禁用/启用、重置密码、强制下线、删除及新建操作
- **THEN** 未授权操作入口与行内菜单项不渲染（当用户无任何行级写权限时不展示无意义的操作菜单项）；删除、强制下线与禁用/启用通过高危确认弹窗进行二次确认；所有写操作提交期间锁定按钮并阻断关闭弹窗，422 字段错误精准回填至对应表单字段，操作成功后展示非阻塞成功提示并刷新列表
