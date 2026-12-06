# system/user-management Specification

## Purpose

定义管理后台管理员账号的持久化初始化、全生命周期 CRUD 管理、安全防护边界、强一致会话失效、跨模块批量查询契约及前端登录与管理员管理交互规范，为权限体系与后续组织架构及运维审计模块提供稳定身份主数据。

## Requirements

### Requirement: 管理员表结构契约
系统 MUST 通过 Phinx 迁移维护 `sys_user` 表（含 `id`、`username` 唯一索引、`password_hash`、`nickname`、`email`、`phone`、`dept_id` 可空与索引、`status` 与索引、`is_super_admin`、`session_version` 默认 `1`、`remark`、`last_login_at`、`last_login_ip`、`created_at`、`updated_at`，不包含 `created_by` 与隐式软删除列 `deleted_at`）。

#### Scenario: 执行数据库迁移创建符合契约的 sys_user 表并支持按目标回滚
- **WHEN** 通过 `php webman db:migrate`（或 Phinx 迁移管理器）执行 `sys_user` 迁移与按目标版本回滚
- **THEN** 迁移创建包含 `username` 唯一索引、`session_version` 与可空 `dept_id` 且不含 `created_by`/`deleted_at` 的 `sys_user` 表，回滚后表被干净移除

### Requirement: 通过 Console 命令初始化与应急重置超级管理员
`system` 模块 MUST 提供 `php webman system:init-admin` 控制台命令，支持交互式隐藏密码输入与非交互参数/标准输入管道（`--username`、`--nickname`、`--password-stdin`、`--password`）创建启用态超级管理员，严禁从 `.env` 环境变量读取默认超管密码；默认保持幂等跳过已有启用超管，支持显式 `--reset-password` 应急重置密码并同步吊销其活跃会话。

#### Scenario: 交互模式隐藏输入密码并首次创建启用态超级管理员
- **WHEN** 运维人员在交互终端执行 `php webman system:init-admin`，输入合法用户名（默认 `admin`，自动去空白转小写）、长度 8 至 64 位且二次确认一致的隐藏密码及可选昵称
- **THEN** 命令通过受控表方法以安全密码哈希创建启用态超级管理员（`is_super_admin = 1`、`status = 1`、`session_version = 1`、`dept_id = null`），退出码为 `0` 且输出中不回显明文密码

#### Scenario: 非交互模式通过选项或标准输入管道创建超级管理员
- **WHEN** 自动化脚本以 `--no-interaction --username=<user> --password-stdin`（或 `--password=<pwd>`）执行 `php webman system:init-admin`
- **THEN** 命令校验参数合法后创建启用态超级管理员并返回退出码 `0`

#### Scenario: 缺少密码、密码过弱、二次确认不一致或用户名非法时拒绝执行
- **WHEN** 非交互模式未提供密码、密码长度不足 8 位或超过 64 位、交互模式两次密码不一致，或用户名不符合 `^[a-z0-9_-]{3,64}$`
- **THEN** 命令输出明确错误提示并返回非零退出码，绝不写入弱口令或默认值

#### Scenario: 同名启用态超管已存在时默认幂等跳过，同名非启用或非超管账号报错中止
- **WHEN** 未传入 `--reset-password` 且目标用户名已存在：若该记录为启用态超级管理员则跳过，若为普通管理员或已禁用超管则中止
- **THEN** 同名启用态超管保持原密码与资料不变并返回退出码 `0`；同名非启用或非超管记录返回非零退出码且绝不隐式提权

#### Scenario: 显式传入 --reset-password 应急重置已有启用超管密码并吊销在线会话
- **WHEN** 目标用户名为已存在的启用态超级管理员且执行 `php webman system:init-admin --reset-password` 提供合法新密码
- **THEN** 命令在事务排他行锁内更新密码哈希并原子递增 `session_version`，提交后同步清理该超管在 Redis 中的全部活跃令牌与权限缓存，旧令牌立即失效（若目标不存在或非启用态超管则返回非零退出码；若 Redis 暂不可用则输出明确告警并返回非零退出码，数据库持久化 `session_version` 仍阻止旧令牌复活）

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
