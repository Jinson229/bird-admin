# system/user-management Specification

## Purpose

定义管理后台管理员账号的持久化初始化、全生命周期 CRUD 管理、安全防护边界、强一致会话失效、跨模块批量查询契约及前端登录与管理员管理交互规范，为权限体系与后续组织架构及运维审计模块提供稳定身份主数据。

## ADDED Requirements

### Requirement: 管理员表结构与幂等超级管理员初始化
系统 MUST 通过迁移维护 `sys_user` 表（含 `id`、`username` 唯一索引、`password_hash`、`nickname`、`email`、`phone`、`dept_id` 可空、`status`、`is_super_admin`、`session_version`、`remark`、`last_login_at`、`last_login_ip`、`created_at`、`updated_at`，不含 `created_by` 与 `deleted_at`），并提供幂等初始化脚本从环境变量读取凭据创建首个超级管理员。

#### Scenario: 配置有效环境变量时首次初始化超级管理员
- **WHEN** 环境变量提供合法 `ADMIN_INIT_USERNAME`（去首尾空格并转小写后符合用户名规则）与不少于 8 位的 `ADMIN_INIT_PASSWORD`，且该用户名尚不存在
- **THEN** 初始化脚本以安全密码哈希创建启用态超级管理员记录（`is_super_admin = 1`、`status = 1`、`session_version = 1`、`dept_id = null`）

#### Scenario: 同名启用态超级管理员已存在时保持幂等
- **WHEN** `ADMIN_INIT_USERNAME` 对应记录已存在且已为启用态超级管理员（`is_super_admin = 1` 且 `status = 1`），再次执行初始化脚本
- **THEN** 初始化脚本跳过创建并保持已有账号密码、状态与资料不变

#### Scenario: 同名账号存在但非启用态超管或初始密码无效时报错中止
- **WHEN** 未设置 `ADMIN_INIT_PASSWORD`、密码不足 8 位，或同名账号已存在但 `is_super_admin != 1` 或 `status != 1`
- **THEN** 初始化脚本抛出明确错误并中止，绝不写入弱口令，也绝不静默跳过或隐式提权普通账号

### Requirement: 管理员分页列表查询、筛选与稳定排序
系统 MUST 提供需权限码 `system:user:list` 的 `GET /api/v1/system/users` 接口，支持 `username` 与 `nickname`（转义 SQL 通配符后的模糊包含匹配）及 `status`（精确匹配 `0`/`1`）筛选与白名单字段（`id`、`username`、`status`、`last_login_at`、`created_at`）排序，返回统一分页契约 `{ items, total, page, page_size }` 与响应头 `X-Request-Id`。

#### Scenario: 默认分页、脱敏序列化与稳定排序查询管理员列表
- **WHEN** 具备 `system:user:list` 权限的管理员未传分页参数请求 `GET /api/v1/system/users`，或传入合法筛选条件与白名单 `sort_by`/`sort_dir`
- **THEN** 系统返回 HTTP 200 与 `{ code: 0, msg, data: { items, total, page: 1, page_size: 20 } }` 及响应头 `X-Request-Id`
- **AND** 排序追加主键 `id` 次级兜底防翻页漂移，每条记录不含 `password_hash`，`is_super_admin` 为布尔值，`last_login_at`/`created_at`/`updated_at` 格式化为带 `+08:00` 的 ISO 8601（空值显式 `null`）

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
系统 MUST 提供 `GET /api/v1/system/users/{id}`（`system:user:view`）与 `POST /api/v1/system/users`（`system:user:create`）；创建校验 `username`（`^[A-Za-z0-9_-]{3,64}$`，入库前 `trim` 并转小写且唯一）、`password`（8..64 位）、`nickname`（1..64 字符）、可选可空 `email`（<=128 合法邮箱，拒空串）、`phone`（`^[0-9+\-\s]{6,32}$`，拒空串）、`remark`（<=255，默认 `""`）与 `status`（`0`/`1`）。

#### Scenario: 查询存在的管理员详情成功
- **WHEN** 具备 `system:user:view` 权限的管理员请求 `GET /api/v1/system/users/{id}` 且目标存在
- **THEN** 系统返回 HTTP 200、脱敏且完成 ISO 8601 与类型规范化的完整管理员资料与响应头 `X-Request-Id`

#### Scenario: 查询不存在的管理员返回 HTTP 404
- **WHEN** 请求不存在的管理员 ID
- **THEN** 系统返回 HTTP 404 统一错误信封及响应头 `X-Request-Id`

#### Scenario: 创建管理员成功并强制白名单写入
- **WHEN** 具备 `system:user:create` 权限的管理员提交合法创建参数（即使请求体夹带 `is_super_admin: true` 等非白名单字段）
- **THEN** 系统仅写入可写白名单字段、将 `username` 规范化为小写并以哈希存储密码，创建 `is_super_admin = false`、`session_version = 1`、`dept_id = null` 的普通管理员并返回 HTTP 200

#### Scenario: 用户名冲突或参数非法分别返回 HTTP 409 与 HTTP 422
- **WHEN** 创建时规范化后的 `username` 已存在（含大小写变体或并发撞唯一索引），或必填项缺失、`email`/`phone` 传入空字符串 `""` 或格式非法、密码不足 8 位、`remark` 超过 255 字符
- **THEN** 用户名冲突返回 HTTP 409 统一错误信封，字段校验失败返回 HTTP 422 与字段级 `errors` 明细

### Requirement: 管理员编辑、重置密码、强制下线与受保护硬删
系统 MUST 提供编辑（`PUT /api/v1/system/users/{id}`，`system:user:update`，校验必填 `nickname` 1..64 与 `status` 0/1、可选可空 `email`/`phone` 拒空串、`remark` <=255）、重置密码（`PUT /api/v1/system/users/{id}/password`，`system:user:reset-password`，校验 `new_password` 8..64 与 `new_password_confirmation` 一致）、强制下线（`POST /api/v1/system/users/{id}/kick`，`system:user:kick`）与硬删（`DELETE /api/v1/system/users/{id}`，`system:user:delete`）。

#### Scenario: 编辑资料与禁用账号并强一致吊销全部会话
- **WHEN** 具备 `system:user:update` 权限的管理员更新目标账号资料或将 `status` 切换为禁用（`0`）
- **THEN** 系统仅更新可写字段并返回规范化后的脱敏资料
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

### Requirement: 自身保护与超级管理员越权防护
系统 MUST 对敏感账号变更施加不可绕过的安全护栏：禁止任何管理员禁用或删除自身（返回 HTTP 409）；事务排他行锁下禁止禁用或删除系统最后一名启用态超级管理员（返回 HTTP 409）；非超级管理员 MUST 无法编辑、禁用、重置密码、强制下线或删除任何超级管理员账号（返回 HTTP 403）。

#### Scenario: 尝试禁用或删除当前登录账号自身返回 HTTP 409
- **WHEN** 管理员尝试将自身账号的 `status` 改为 `0` 或请求删除自身账号
- **THEN** 系统拒绝该操作并返回 HTTP 409 统一错误信封，不修改账号状态且不吊销当前会话

#### Scenario: 并发或单次尝试禁用或删除最后一名启用态超管返回 HTTP 409
- **WHEN** 系统中仅剩一名启用态超级管理员（或双并发请求同时禁用/删除最后两名启用态超级管理员）
- **THEN** 事务排他行锁确保至少保留一名启用态超级管理员，触发护栏的请求被拒绝并返回 HTTP 409 统一错误信封

#### Scenario: 非超级管理员尝试操作超级管理员账号返回 HTTP 403
- **WHEN** 持有 `system:user:*` 权限的普通管理员尝试编辑、禁用、重置密码、强制下线或删除 `is_super_admin = true` 的账号
- **THEN** 系统拦截请求并返回 HTTP 403 统一错误信封，不对目标超级管理员做任何变更

### Requirement: 跨模块管理员批量查询契约
`system` 模块 MUST 对外暴露显式批量查询入口供声明了依赖的其他模块按 ID 集合一次性获取管理员脱敏摘要（`id`、`username`、`nickname`、`status`、`dept_id`），避免列表页跨模块逐条查询引发 N+1 问题。

#### Scenario: 跨模块批量查询并自动去重与脱敏
- **WHEN** 下游模块传入包含重复 ID 及部分不存在 ID 的整型数组调用批量查询接口
- **THEN** 接口通过单次数据库查询返回以 `id` 为键的脱敏摘要映射（跳过不存在 ID，绝不含 `password_hash`）；当输入为空数组时直接返回空数组而不发起数据库查询

### Requirement: 前端登录页与管理员管理交互体验
前端 `system` 模块 MUST 提供独立的登录页面、修改个人密码弹窗（经模块装配入口注入顶栏）以及管理员账号管理页面，完整覆盖加载态、空态、错误态、无权限态、按权限码显隐操作按钮、Schema 表单校验与后端 422 字段回填、筛选分页请求竞态保护以及写操作防重复提交锁定。

#### Scenario: 登录页校验、错误提示、防重提交与安全回跳
- **WHEN** 用户在 `/login` 输入账号密码并提交登录表单
- **THEN** 提交过程中按钮锁定防重复提交；登录成功后经显式映射保存会话并跳转回安全相对 `redirect` 路径（无或非法则进入首页）；密码错误 401、限流 429 或 422 校验错误在表单内明确提示

#### Scenario: 管理员列表呈现完整状态与请求竞态保护
- **WHEN** 管理员访问 `/system/users` 并在加载中、无筛选结果、接口报错或快速连续切换筛选条件与页码时
- **THEN** 界面分别正确展示加载态、空态、可重试错误态；后发出的查询取消或覆盖过期查询响应，避免旧数据覆盖新结果

#### Scenario: 按钮级权限控制与高危操作防重确认
- **WHEN** 当前用户仅具备部分权限或触发新建、编辑、重置密码、强制下线、删除操作
- **THEN** 未授权操作按钮不渲染；删除、强制下线与禁用操作提供明确确认交互，提交期间锁定防重复提交，且 422 字段错误精准回填至对应表单项
