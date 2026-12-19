# ops/audit-logs Delta Specification

## ADDED Requirements

### Requirement: 操作审计动作标识跨语言渲染与历史兼容
业务接口的操作审计注解 MUST 记录语言无关的稳定英文动作标识键（如 `system.user.create`、`system.menu.sync`）写入 `ops_operation_log.action_label`，无需改动数据库表结构；前端操作日志列表与详情弹窗 MUST 按当前活动语言将该标识键翻译为本地化动作名称，遇到历史遗留中文文案或未知动作标识时 MUST 原样回退展示。

#### Scenario: 稳定动作标识键在中英文界面分别渲染且兼容历史中文记录
- **WHEN** `ops_operation_log` 同时包含新写入的 `action_label = "system.user.create"` 与历史记录 `action_label = "新建管理员"`，用户在前端切换简体中文与英文查看操作日志列表及详情
- **THEN** 新记录在中文界面渲染为「新建管理员」、在英文界面渲染为 `Create Administrator`
- **AND** 历史记录在两种语言下均安全回退原样展示「新建管理员」，不显示空白或原始命名空间前缀报错

## MODIFIED Requirements

### Requirement: 前端登录日志与操作日志只读页面交互
前端 `ops` 模块 MUST 提供 `/ops/login-logs` 与 `/ops/operation-logs` 页面（采用极简无多余卡片标题的紧凑筛选栏、统一「查询」/「重置」按钮与标准分页），完整覆盖加载/空/错/无权态、筛选分页 `AbortSignal` 竞态保护、按钮级详情权限控制、全界面与日期选择器中英文切换、操作动作标识及登录动作/结果本地化展示（兼容历史原值回退）及只读详情弹窗（优先美化格式化 JSON，解析异常时平滑回退纯文本展示）。

#### Scenario: 日志页筛选竞态保护、状态视图与详情弹窗格式化回退展示
- **WHEN** 管理员在中文或英文界面访问 `/ops/login-logs` 或 `/ops/operation-logs` 切换筛选条件、翻页或点击查看详情（含仅持 `list` 无 `view` 权限）
- **THEN** 页面以当前活动语言正确呈现筛选控件、列头、状态徽章与加载/空/错态，连续筛选中止过期请求防旧结果覆盖；无 `view` 权限时隐藏详情入口，有权限点击打开只读详情弹窗清晰展示 `X-Request-Id` 与格式化脱敏参数（若内容非合法 JSON 自动安全回退纯文本不崩溃）
