# Spec Delta

## MODIFIED Requirements

### Requirement: 数据库迁移配置与真实 MySQL 隔离验证
项目 MUST 提供基于环境变量驱动的数据库迁移配置（兼容 `APP_ENV=local` 自动映射至开发迁移环境）与隔离测试表验证能力，于真实 MySQL 环境中验证迁移、回滚、分页计数、关联数组返回、事件异常回滚、嵌套事务局部回滚与提交后回调行为。

#### Scenario: 迁移配置从环境变量读取连接信息
- **WHEN** 执行迁移配置加载并设置数据库连接环境变量
- **THEN** 迁移工具解析到正确的数据库主机、端口、库名与迁移目录路径，且配置文件本身不包含明文生产密码

#### Scenario: 本地开发环境变量 APP_ENV=local 自动映射至有效迁移环境
- **WHEN** 环境变量设置 `APP_ENV=local` 且未显式传入 `-e` 参数加载迁移配置
- **THEN** 迁移配置的默认环境自动解析为有效开发环境，无需额外传参即可正常执行迁移与状态检查

#### Scenario: 真实 MySQL 隔离表验证分页、事务与事件回滚
- **WHEN** 在配置了 MySQL 服务容器的测试环境中运行集成测试套件
- **THEN** 系统使用测试专用临时表验证分页总数与纯关联数组结果、监听器异常引发的真实事务回滚、嵌套 savepoint 局部回滚以及外层提交后回调按序触发

## ADDED Requirements

### Requirement: Webman Console 集成 Phinx 迁移与填充命令
后端 CLI MUST 在 `webman/console` 下统一提供 `db:migrate`、`db:rollback`、`db:status`、`db:seed`、`db:make-migration` 与 `db:make-seed` 六条命令，直接复用 Phinx 原生命令能力与全部参数选项（`-e`、`-t`、`-d`、`-k`、`--dry-run`、`--fake`、`-s`、`-c`），默认定位项目 `phinx.php` 且不与 Webman 内置顶层 `status` 命令冲突。

#### Scenario: 通过 php webman list 发现全部 db:* 迁移与填充命令
- **WHEN** 在后端目录执行 `php webman list`
- **THEN** 命令清单包含 `db:migrate`、`db:rollback`、`db:status`、`db:seed`、`db:make-migration` 与 `db:make-seed`，且 Webman 内置 `status` 命令保持正常工作

#### Scenario: 通过 db:migrate、db:status、db:rollback 与 db:seed 执行真实数据库迁移与填充
- **WHEN** 在隔离测试环境通过 `php webman db:migrate -e testing`、`db:status -e testing`、`db:seed -e testing` 与 `db:rollback -e testing -t 0` 执行操作
- **THEN** 命令正确定位 `phinx.php` 完成建表、状态展示、填充与指定目标回滚，返回对应退出码且支持 `--dry-run` 等 Phinx 原生参数

#### Scenario: 通过 db:make-migration 与 db:make-seed 生成标准迁移或填充文件
- **WHEN** 开发者执行 `php webman db:make-migration <MigrationName>` 或 `php webman db:make-seed <SeederName>`
- **THEN** 命令按 `phinx.php` 配置路径在 `database/migrations/` 或 `database/seeds/` 下生成标准 Phinx 模板文件
