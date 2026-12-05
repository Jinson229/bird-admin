# Spec Delta

## REMOVED Requirements

### Requirement: 管理员表结构与幂等超级管理员初始化
**Reason**: 超级管理员一次性初始化凭据不应滞留在 `.env` 环境变量中，且不再由 `SuperAdminSeeder` 承担初始化职责，统一迁移至 `php webman system:init-admin` 控制台命令。
**Migration**: 表结构约束拆分至新增需求「管理员表结构契约」；超管初始化与应急重置迁移至新增需求「通过 Console 命令初始化与应急重置超级管理员」，原 `.env` 中的 `ADMIN_INIT_USERNAME` 与 `ADMIN_INIT_PASSWORD` 配置项废除。

## ADDED Requirements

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
