# Spec Delta

## ADDED Requirements

### Requirement: 当前登录管理员个人资料查询与自助更新
系统 MUST 提供仅需登录即可访问的 `GET /api/v1/auth/profile` 与 `PUT /api/v1/auth/profile` 接口，支持当前管理员查看完整脱敏个人资料与归属概览，并仅限自助修改 `nickname`、`email`、`phone` 与 `remark`（自我简介）；更新 MUST 仅写白名单字段、保留显式 `null` 语义且不递增 `session_version`。

#### Scenario: 查询当前登录管理员完整个人资料
- **WHEN** 已认证客户端携带有效 Bearer Token 请求 `GET /api/v1/auth/profile`
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data }` 及响应头 `X-Request-Id`
- **AND** `data` 包含 `id`、`username`、`nickname`、`email`、`phone`、`remark`、`dept_id`、`dept_name`、`status`、布尔型 `is_super_admin`、启用态 `roles` 摘要数组、`data_scope` 对象、ISO 8601 `last_login_at`、`last_login_ip`、`created_at` 与 `updated_at`，绝不含 `password_hash` 或 `session_version`

#### Scenario: 自助更新个人基础资料成功且不中断在线会话
- **WHEN** 已认证客户端向 `PUT /api/v1/auth/profile` 提交合法的 `nickname`（1 至 64 字符）、可空 `email`、可空 `phone` 与可空 `remark`（最长 255 字符）
- **THEN** 系统在事务内校验当前账号仍处于启用态后仅更新白名单字段与 `updated_at`，返回 HTTP 200、最新个人资料与响应头 `X-Request-Id`
- **AND** `session_version` 保持不变，当前与同账号其他在线会话均保持有效，且操作记录写入审计日志

#### Scenario: 提交非法字段、空串清空或越权特权字段时按安全契约处理
- **WHEN** 客户端向 `PUT /api/v1/auth/profile` 提交空 `nickname`、格式错误的 `email`/`phone`、用空字符串 `""` 替代 `null` 的 `email`/`phone` 或超长 `remark`
- **THEN** 系统返回 HTTP 422 与字段级 `errors` 明细及响应头 `X-Request-Id`，不写入任何变更
- **AND** 若请求体额外夹带 `username`、`status`、`dept_id`、`role_ids`、`is_super_admin` 或 `session_version`，系统 MUST 忽略且绝不修改这些受控字段

#### Scenario: 未认证或账号已禁用访问个人资料接口返回 HTTP 401
- **WHEN** 匿名客户端、已失效令牌或已禁用账号请求 `GET /api/v1/auth/profile` 或 `PUT /api/v1/auth/profile`
- **THEN** 系统返回 HTTP 401 统一错误信封及响应头 `X-Request-Id`

### Requirement: 当前账号多端在线会话查询与自主下线
系统 MUST 提供仅需登录即可访问的 `GET /api/v1/auth/sessions`、`DELETE /api/v1/auth/sessions/{sessionId}` 与 `POST /api/v1/auth/sessions/revoke-others` 接口，用于查看当前账号的活跃多端会话并下线其他单个或全部在线设备；响应 MUST 返回服务端派生的不可逆 `session_id` 而绝不暴露原始令牌哈希。

#### Scenario: 查询当前账号全部活跃在线会话并标记当前设备
- **WHEN** 同一管理员账号在设备 A 与设备 B 均处于有效登录状态，设备 A 请求 `GET /api/v1/auth/sessions`
- **THEN** 系统过滤已过期及 `session_version` 不匹配的失效会话并同步清理悬空索引成员，返回 HTTP 200、`{ code: 0, msg, data: { items } }` 及响应头 `X-Request-Id`
- **AND** 每条会话仅包含派生 `session_id`、布尔型 `is_current`、`ip`、`user_agent`、ISO 8601 `issued_at` 与 `expires_at`（不含明文令牌与原始 `token_hash`），并按 `is_current DESC, issued_at DESC, session_id ASC` 稳定排序

#### Scenario: 精准下线当前账号的其他单个在线设备
- **WHEN** 设备 A 调用 `DELETE /api/v1/auth/sessions/{sessionId}` 指定设备 B 的 `session_id`
- **THEN** 系统仅在当前用户会话索引内匹配并吊销设备 B 对应令牌，返回 HTTP 200 及响应头 `X-Request-Id` 并写入审计日志
- **AND** 设备 B 后续请求立即返回 HTTP 401，设备 A 当前会话继续保持有效

#### Scenario: 尝试下线当前设备或不存在/他人的会话被拒绝
- **WHEN** 设备 A 调用 `DELETE /api/v1/auth/sessions/{sessionId}` 传入当前设备的 `session_id`，或传入不存在/属于其他管理员的 `session_id`
- **THEN** 指向当前设备时返回 HTTP 422 提示走退出登录流程，不存在或不属于当前管理员时返回 HTTP 404，均不影响任何既有在线会话

#### Scenario: 一键下线其他全部在线设备并保留当前会话
- **WHEN** 设备 A 调用 `POST /api/v1/auth/sessions/revoke-others`
- **THEN** 系统批量吊销当前账号除设备 A 外的全部活跃会话并返回 HTTP 200、`{ revoked_count }` 及响应头 `X-Request-Id` 并写入审计日志
- **AND** 其他设备令牌立即失效返回 HTTP 401，设备 A 当前令牌与账号 `session_version` 保持不变

#### Scenario: 未认证或会话存储不可用时拒绝访问
- **WHEN** 未认证客户端请求任一在线会话接口，或执行会话查询/下线时底层会话存储不可用
- **THEN** 未认证请求返回 HTTP 401，会话存储故障 fail-closed 返回 HTTP 503 统一错误信封及响应头 `X-Request-Id`
