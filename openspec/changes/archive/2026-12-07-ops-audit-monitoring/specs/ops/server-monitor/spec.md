# ops/server-monitor Specification

## Purpose

定义运维管理模块的只读服务运行态监控概览能力，明确认证前置条件、当前 Worker 进程指标与宿主机磁盘指标契约以及认证通过后的 MySQL/Redis 限时异常隔离探活，确保故障不扩散且绝不泄露任何环境凭证或内部堆栈。

## ADDED Requirements

### Requirement: 只读服务运行态与认证后限时依赖探活接口
系统 MUST 提供需权限码 `ops:server:view` 的 `GET /api/v1/ops/server` 只读接口：认证前置阶段遵循全站 fail-closed 基线（认证依赖 MySQL/Redis 不可用时由认证器返回 HTTP 503，外围存活探测走公开接口 `GET /api/v1/health`）；通过认证与授权进入监控服务后，返回当前 Worker 进程运行指标、项目所在宿主机磁盘指标及单次限时 <= 1000ms 的 MySQL/Redis 探活结果，严禁输出密码、DSN、敏感路径或堆栈。

#### Scenario: 通过认证授权后查询 Worker 指标、磁盘指标与 MySQL/Redis 探活成功
- **WHEN** 具备 `ops:server:view` 权限的管理员通过认证授权请求 `GET /api/v1/ops/server` 且探活 MySQL 与 Redis 均正常
- **THEN** 系统返回 HTTP 200、`{ code: 0, msg, data: { runtime, disk, dependencies: { mysql, redis } } }` 与响应头 `X-Request-Id`
- **AND** `runtime` 包含当前 Worker 指标（`php_version`、`sapi`、`os`、`timezone`、`server_time`、`worker_memory_bytes`、`worker_peak_memory_bytes`、`memory_limit`、`worker_uptime_seconds`）；`disk` 包含宿主机分区指标（`total_bytes`/`free_bytes`/`used_bytes`/`usage_percent`，不可读字段显式 `null`）；`dependencies.{mysql,redis}` 返回 `status: "ok"`、非负整数 `latency_ms` 与版本号字符串

#### Scenario: 认证通过后单个依赖探活超时或异常时限时隔离降级返回 HTTP 200
- **WHEN** 请求已通过认证授权进入监控服务，但随后的 MySQL 或 Redis 探活连接失败或超过 1000ms 超时预算
- **THEN** 故障探针在预算内中止并隔离异常，对应依赖返回 `{ status: "error", latency_ms: null, version: null }`（不含异常堆栈、SQL 或凭证），接口仍返回 HTTP 200 正常展示其余运行指标

#### Scenario: 未认证、认证阶段存储不可用或缺少权限码被拒绝
- **WHEN** 未携带有效令牌、认证阶段会话存储不可用，或已认证但缺少 `ops:server:view` 权限码请求 `GET /api/v1/ops/server`
- **THEN** 未认证返回 HTTP 401，认证阶段存储不可用 fail-closed 返回 HTTP 503，无权返回 HTTP 403，且均携带响应头 `X-Request-Id`

### Requirement: 前端服务监控概览页面交互
前端 `ops` 模块 MUST 提供 `/ops/server` 只读监控页面（采用标准 UI 原语卡片与状态徽章，无多余卡片技术副标题），清晰区分当前 Worker 进程指标与宿主机磁盘指标，完整覆盖加载态、错误重试态、手动刷新防并发乱序及无权态。

#### Scenario: 服务监控页展示指标、异常依赖状态与手动刷新
- **WHEN** 管理员访问 `/ops/server` 并查看加载态、正常/降级探活结果（含 `disk` 指标为 `null` 的占位展示）、接口错误态或点击刷新按钮
- **THEN** 界面分别正确渲染加载态、指标卡片（字节/百分比/秒/毫秒单位清晰，`ok`/`error` 语义徽章）、带 `X-Request-Id` 的可重试错误态；刷新请求透传取消信号防竞态，无权访问展示 403 视图
