# ops/audit-logs Specification

## Purpose

定义运维管理模块的登录日志与操作审计日志持久化契约（统一采用 `created_at` 时间列）、全局可见与列表/详情字段隔离策略、基于单向事件订阅的非阻断落库与超时容错、跨模块防 N+1 操作者信息补齐、只读分页筛选与详情查询、分块日志清理命令以及前端日志查询页面交互行为。

## Requirements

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
前端 `ops` 模块 MUST 提供 `/ops/login-logs` 与 `/ops/operation-logs` 页面（采用极简无多余卡片标题的紧凑筛选栏、统一「查询」/「重置」按钮与标准分页），完整覆盖加载/空/错/无权态、筛选分页 `AbortSignal` 竞态保护、按钮级详情权限控制、全界面与日期选择器中英文切换、操作动作标识及登录动作/结果本地化展示（兼容历史原值回退）及只读详情弹窗（优先美化格式化 JSON，解析异常时平滑回退纯文本展示）。

#### Scenario: 日志页筛选竞态保护、状态视图与详情弹窗格式化回退展示
- **WHEN** 管理员在中文或英文界面访问 `/ops/login-logs` 或 `/ops/operation-logs` 切换筛选条件、翻页或点击查看详情（含仅持 `list` 无 `view` 权限）
- **THEN** 页面以当前活动语言正确呈现筛选控件、列头、状态徽章与加载/空/错态，连续筛选中止过期请求防旧结果覆盖；无 `view` 权限时隐藏详情入口，有权限点击打开只读详情弹窗清晰展示 `X-Request-Id` 与格式化脱敏参数（若内容非合法 JSON 自动安全回退纯文本不崩溃）

### Requirement: 日志页面日期快捷范围

登录日志与操作日志页面 MUST 提供基于官方 shadcn/ui Base UI（`Popover` + `Calendar` 双月范围选择）的一致日期时间范围选择器，并在弹窗左侧栏整合快捷范围入口，包含今天、昨天、本周、上周、本月、上月、最近 7 天、最近 30 天。范围 MUST 以点击时的一次当前时间和浏览器本地日历计算，周一为周起点；今天、本周、本月及最近天数范围截至当前时刻（整秒），过去完整周期包含其最后一秒。

#### Scenario: 选择今天本周本月

- **WHEN** 用户打开任一日志页的日期时间范围选择器并在弹窗左侧栏选择「今天」「本周」或「本月」
- **THEN** 开始时间分别设置为本地今日零点、本周一零点或本月一日零点，结束时间为本次点击时的当前整秒时间
- **AND** 两端使用同一次取到的当前时间计算，精度为秒，不包含未来时刻

#### Scenario: 选择昨天上周上月

- **WHEN** 用户在范围选择器弹窗左侧栏选择「昨天」「上周」或「上月」
- **THEN** 范围分别覆盖昨日、上一个周一至周日、上一个自然月的完整本地日历周期
- **AND** 开始时间为周期首日 `00:00:00`，结束时间为下一周期开始前一秒，正常日末显示 `23:59:59`，不遗漏最后一分钟的数据

#### Scenario: 最近天数包含今天

- **WHEN** 用户在范围选择器弹窗左侧栏选择「最近 7 天」或「最近 30 天」
- **THEN** 开始时间为包含今天在内的第 7 天或第 30 天零点，结束时间为本次点击时的当前整秒时间
- **AND** 例如本地当前时间为 `2026-12-08 14:30:00` 时，两种开始时间分别为 `2026-12-02 00:00:00` 与 `2026-11-09 00:00:00`

#### Scenario: 跨月跨年闰年和时区偏移变化保持自然周期

- **WHEN** 快捷范围跨越月末、年末、闰年二月或本地时区偏移变化
- **THEN** 按真实本地日历确定起止边界与周一，不以固定 24 小时乘天数替代自然日期计算，不生成不存在的日期或错误周期

### Requirement: 日志时间筛选的时区整秒一致性与校验

日志页面的快捷与自定义时间 MUST 与浏览器本地时间显示一致；向既有列表接口提交时间时 MUST 序列化为截断至整秒、带明确偏移或 `Z` 的 ISO 8601（不含毫秒小数），供后端换算为 `Asia/Shanghai` 闭区间查询。页面 MUST 通过双月范围日历选择起止日期并在弹窗底部提供秒级 `HH:mm:ss` 开始/结束时间微调输入，同时保留单边范围、清空范围，并阻止不完整/坏输入及倒挂范围发出查询。

#### Scenario: 浏览器与服务端时区不同仍筛选正确时间段

- **WHEN** 用户浏览器的本地时区不同于 `Asia/Shanghai` 并选择或微调日期时间范围
- **THEN** 页面触发按钮与弹窗显示本地可读日期时间，查询参数 `start_time`/`end_time` 携带明确时区且精确到整秒（无小数秒偏差），后端按其表示的真实时刻换算查询
- **AND** 接口继续遵守 `start_time <= created_at <= end_time` 的既有闭区间契约，界面不要求用户自行换算时区

#### Scenario: 自定义日期时间与单边范围

- **WHEN** 用户在双月日历点选起止日期并在弹窗底部微调起止秒级时间（`HH:mm:ss`），或仅点选开始日期形成单边范围
- **THEN** 查询时保留秒级精度并提交有效端的带时区整秒值，空端省略对应参数
- **AND** 不把空值转换为无效日期、当前时间或意外的零点边界

#### Scenario: 坏输入、非法日期与倒挂范围阻止查询

- **WHEN** 弹窗底部的秒级时间输入出现浏览器不完整/坏输入（`validity.badInput`）、日期纯函数收到非法日期字符串（如 `2026-02-30`），或开始时间晚于结束时间
- **THEN** 页面给出明确错误提示且不发出新的列表请求；倒挂范围保留当前两端有效输入供用户修改，纯函数拒绝非法日期
- **AND** 若后端仍返回时间参数的 HTTP 422，页面沿用既有错误展示及 `X-Request-Id` 信息，不静默改写范围

### Requirement: 日志筛选草稿与显式查询一致性

日期快捷选择、手动输入及单字段清除 MUST 只修改当前日志页的筛选草稿，点击「查询」后一次应用全部条件并回到第一页；「重置」恢复默认分页排序并重新查询。切换后台标签 MUST 保存具体时间范围，不自动重算相对时间或触发未提交的筛选，且完全保持既有权限、状态视图与请求竞态保护。

#### Scenario: 快捷选择和清除不立即查询

- **WHEN** 用户选择日期快捷项、手动修改时间，或清除日志动作/结果/方法及日期范围
- **THEN** 只更新对应草稿，列表仍显示当前已应用查询，其他筛选值不变
- **AND** 点击「查询」时提交一次完整条件，清空的筛选参数被省略，页码回到 `1`

#### Scenario: 重置恢复默认日志查询

- **WHEN** 用户在任一日志页点击「重置」
- **THEN** 清空筛选草稿与范围错误，恢复默认第一页、每页 `20` 条及 `created_at DESC, id DESC` 的稳定排序，并按既有行为查询列表

#### Scenario: 标签切换保留具体范围且不移动截止时间

- **WHEN** 用户在日志页选择快捷范围、执行查询后切换到其他标签，经过时间或日期边界后返回
- **THEN** 恢复保存的具体起止时间、筛选草稿、已应用查询及分页，不把范围自动滚动到返回时的新时间
- **AND** 用户再次点击快捷项时才重新计算范围，界面以具体时间展示保存结果，避免把旧范围误显示为新的「今天」

#### Scenario: 连续查询与标签往返保持既有保护

- **WHEN** 用户快速提交不同范围、翻页或切换标签
- **THEN** 过期只读请求被取消或其结果被忽略，最新已应用条件决定显示结果，既有权限控制、状态视图与 401/403/422 契约保持不变

### Requirement: 操作审计动作标识跨语言渲染与历史兼容
业务接口的操作审计注解 MUST 记录语言无关的稳定英文动作标识键（如 `system.user.create`、`system.menu.sync`）写入 `ops_operation_log.action_label`，无需改动数据库表结构；前端操作日志列表与详情弹窗 MUST 按当前活动语言将该标识键翻译为本地化动作名称，遇到历史遗留中文文案或未知动作标识时 MUST 原样回退展示。

#### Scenario: 稳定动作标识键在中英文界面分别渲染且兼容历史中文记录
- **WHEN** `ops_operation_log` 同时包含新写入的 `action_label = "system.user.create"` 与历史记录 `action_label = "新建管理员"`，用户在前端切换简体中文与英文查看操作日志列表及详情
- **THEN** 新记录在中文界面渲染为「新建管理员」、在英文界面渲染为 `Create Administrator`
- **AND** 历史记录在两种语言下均安全回退原样展示「新建管理员」，不显示空白或原始命名空间前缀报错
