# ops/audit-logs Specification

## Purpose

定义运维管理模块的登录日志与操作审计日志持久化契约（统一采用 `created_at` 时间列）、全局可见与列表/详情字段隔离策略、基于单向事件订阅的非阻断落库与超时容错、跨模块防 N+1 操作者信息补齐、只读分页筛选与详情查询、分块日志清理命令以及前端日志查询页面交互行为。

## ADDED Requirements

### Requirement: 审计日志表契约与非阻断事件落库
系统 MUST 通过迁移维护只追加不可变的 `ops_login_log` 与 `ops_operation_log` 表（统一使用 `created_at` 记录发生时间并建索引，无 `deleted_at`）；`ops` 模块（`layer: core`, `requires: ['system']`）MUST 通过无状态监听器订阅 `system` 认证事件与 `common` 写操作事件，在独立于主业务事务的非阻断路径中将脱敏审计记录落库，落库失败允许丢弃该条记录并仅记录白名单安全告警日志。

#### Scenario: 认证与写操作事件触发非阻断审计落库且独立于主业务事务
- **WHEN** 管理员登录成功、登录失败（含限流 429）、退出登录，或已认证用户完成触发操作审计的 HTTP 请求（含 200 及 403/404/409/422/500），且超长 `User-Agent` 超过 512 字节
- **THEN** `ops` 监听器在主业务事务之外将规范化且已脱敏、合法 JSON 截断与 `user_agent` UTF-8 截断（<= 512 字节）的记录分别写入 `ops_login_log` 或 `ops_operation_log`（含 `created_at` 与 `request_id`）
- **AND** 若审计落库超时或异常，监听器隔离异常允许丢弃该条审计记录，仅将白名单安全字段（`event`/`request_id`/`user_id`/`method`/`path`/`route_name`/`exception_class`/`error_category`）写入错误日志（严禁写入原始异常消息、SQL 或未脱敏请求体），绝不阻断或改写主业务响应

#### Scenario: 迁移创建审计表并支持按目标回滚
- **WHEN** 执行 `php webman db:migrate` 与按目标回滚
- **THEN** 迁移创建含 `created_at`、`user_id`、`request_id` 等索引的 `ops_login_log` 与 `ops_operation_log` 表，回滚后两张表被干净移除

### Requirement: 登录日志全局只读分页筛选与列表/详情字段隔离
系统 MUST 提供需权限码 `ops:login-log:list` 的全局分页接口 `GET /api/v1/ops/login-logs`（不受部门 DataScope 裁剪，确保外部爆破与失败日志完整可见）与详情接口 `GET /api/v1/ops/login-logs/{id}`（`ops:login-log:view`）；列表仅返回摘要字段（`id`/`user_id`/`username`/`nickname`/`action`/`status`/`reason`/`client_ip`/`request_id`/`created_at`，不含 `user_agent`），详情返回含 `user_agent` 的完整记录；支持 `Asia/Shanghai` 闭区间时间筛选与 `UserApi::findByIds()` 批量补齐昵称，不提供修改或单条删除接口。

#### Scenario: 默认分页、闭区间时间段筛选、空列表、防 N+1 与列表详情隔离查询
- **WHEN** 具备 `ops:login-log:list` 或 `ops:login-log:view` 权限的管理员查询登录日志列表（默认 `created_at DESC, id DESC`、支持 `username`/`client_ip`/`action`/`status`/`request_id` 及 ISO 8601 或 `Y-m-d H:i:s` 闭区间 `start_time <= created_at <= end_time`）或单条详情
- **THEN** 列表返回 HTTP 200、`{ code: 0, msg, data: { items, total, page, page_size } }` 与 `X-Request-Id`，单次批量装配 `nickname`，列表项不包含 `user_agent`，无匹配返回空 `items`；详情返回含 `user_agent` 的完整记录，不存在返回 HTTP 404

#### Scenario: 分页参数越界、非法时间段、未认证或缺少权限被拒绝
- **WHEN** 请求传入 `page_size > 100`、`page_size < 1`、`page < 1`、非整数分页参数、非法时间格式、`start_time > end_time` 或非白名单排序（`id`/`created_at`/`status`），或未认证、缺少权限码
- **THEN** 参数非法返回 HTTP 422 及字段级 `errors`，未认证返回 HTTP 401，无权返回 HTTP 403，且均携带响应头 `X-Request-Id`

### Requirement: 操作审计日志全局只读分页筛选与列表/详情字段隔离
系统 MUST 提供需权限码 `ops:operation-log:list` 的全局分页接口 `GET /api/v1/ops/operation-logs`（不受部门 DataScope 裁剪）与详情接口 `GET /api/v1/ops/operation-logs/{id}`（`ops:operation-log:view`）；列表仅返回摘要字段（`id`/`user_id`/`username`/`nickname`/`method`/`path`/`route_name`/`permission_code`/`action_label`/`http_status`/`response_code`/`duration_ms`/`client_ip`/`request_id`/`created_at`，严禁在列表返回 `request_query`/`request_body`/`error_message`/`user_agent` 防绕过详情权限），详情才返回完整脱敏参数与错误摘要；不提供修改或单条删除接口。

#### Scenario: 分页查询操作日志摘要与授权查看完整脱敏详情
- **WHEN** 具备 `ops:operation-log:list` 权限的管理员查询列表（支持 `username`/`method`/`path`/`route_name`/`permission_code`/`http_status`/`request_id` 与闭区间 `start_time`/`end_time`，白名单排序 `id`/`created_at`/`duration_ms`/`http_status`），或具备 `ops:operation-log:view` 权限的管理员查询单条详情
- **THEN** 列表返回统一分页结构、批量补齐的 `nickname` 且不包含 `request_query`/`request_body`/`error_message`/`user_agent`；详情返回完整合法 JSON 字符串（或 `null`）形式的脱敏 `request_query`/`request_body`、`error_message` 与 `user_agent`（不存在返 404，绝不含明文密码、Token、邮箱、电话或 SQL 堆栈）

#### Scenario: 分页参数越界、非法筛选条件、未认证或缺少权限被拒绝
- **WHEN** 请求传入越界/非整数分页参数、非法 `http_status`/`method`/时间格式、`start_time > end_time` 或非白名单 `sort_by`，或未认证、缺少 `ops:operation-log:list`/`view` 权限
- **THEN** 参数非法返回 HTTP 422 及字段级 `errors`，未认证返回 HTTP 401，无权返回 HTTP 403

### Requirement: 分块清理过期审计日志控制台命令
`ops` 模块 MUST 注册并暴露 `php webman ops:prune-logs` 命令（支持 `--days=90` 范围 `1..3650`、`--chunk=1000` 范围 `100..10000`、`--type=all|login|operation` 与 `--dry-run`），按 `created_at` 截止时间分块删除过期记录，避免长事务锁表与内存膨胀。

#### Scenario: 演练模式统计与正式分块清理过期审计日志
- **WHEN** 运维执行 `php webman ops:prune-logs --days=90 --dry-run` 或正式执行 `php webman ops:prune-logs --days=90 --chunk=500 --type=all`
- **THEN** `--dry-run` 仅输出预计清理条数不删库；正式执行按主键分块循环清理 `created_at` 早于保留期的登录与操作日志并输出清理计数，退出码为 `0`

#### Scenario: 非法保留天数、分块大小或日志类型参数拒绝执行
- **WHEN** 传入 `--days=0`、`--days=9999`、`--chunk=10` 或未知 `--type`
- **THEN** 命令输出明确错误提示并返回非零退出码，不执行任何删除

### Requirement: 前端登录日志与操作日志只读页面交互
前端 `ops` 模块 MUST 提供 `/ops/login-logs` 与 `/ops/operation-logs` 页面（采用极简无多余卡片标题的紧凑筛选栏、统一「查询」/「重置」按钮与标准分页），完整覆盖加载/空/错/无权态、筛选分页 `AbortSignal` 竞态保护、按钮级详情权限控制及只读详情弹窗（优先美化格式化 JSON，解析异常时平滑回退纯文本展示）。

#### Scenario: 日志页筛选竞态保护、状态视图与详情弹窗格式化回退展示
- **WHEN** 管理员访问 `/ops/login-logs` 或 `/ops/operation-logs` 切换筛选条件、翻页或点击查看详情（含仅持 `list` 无 `view` 权限）
- **THEN** 页面正确呈现加载/空/错态，连续筛选中止过期请求防旧结果覆盖；无 `view` 权限时隐藏详情入口，有权限点击打开只读详情弹窗清晰展示 `X-Request-Id` 与格式化脱敏参数（若内容非合法 JSON 自动安全回退纯文本不崩溃）
