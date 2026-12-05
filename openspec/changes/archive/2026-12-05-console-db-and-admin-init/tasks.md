# Tasks

## 1. Phinx 环境兼容与 Webman Console `db:*` 命令集成

- [x] 1.1 更新 `backend/phinx.php` 兼容 `APP_ENV=local`（与 `dev` 一并映射到 `development` 环境，兜底默认 `development`），并更新 `backend/tests/Unit/Config/EnvAndPhinxTest.php` 验证 `APP_ENV=local`/`development`/`testing`/`production` 均解析到有效迁移环境且无硬编码密钥。
- [x] 1.2 在 `backend/app/command/` 实现 `PhinxConfigOptionTrait` 与 6 个极薄 Phinx 命令子类（`DbMigrateCommand` `db:migrate`、`DbRollbackCommand` `db:rollback`、`DbStatusCommand` `db:status`、`DbSeedCommand` `db:seed`、`DbMakeMigrationCommand` `db:make-migration`、`DbMakeSeedCommand` `db:make-seed`），默认定位 `base_path('phinx.php')` 并完整保留 Phinx 原生参数；将 `app/command` 加入 `backend/phpstan.neon` 路径；编写 Pest 测试验证 `php webman list` 注册全部 6 条 `db:*` 命令、不与内置 `status` 冲突，并验证命令选项定义与 `db:make-migration`/`db:make-seed` 模板路径解析正常。

## 2. 模块清单 `commands` 扩展与 `backend/webman` 自动注册

- [x] 2.1 扩展 `backend/app/common/module/ModuleRegistry.php` 支持 `module.php` 可选字段 `commands`（默认 `[]`），在启动期校验每个命令类存在、非抽象、继承 `Symfony\Component\Console\Command\Command`、具非空命令名且跨模块不重名，并提供 `commands(): list<class-string>` 按模块拓扑序返回；更新 `backend/webman` 自动注册 `ModuleRegistry::instance()->commands()`；在 `backend/tests/Unit/Module/ModuleRegistryTest.php` 补充合法注册、无效类/抽象类/非 Command 类及跨模块重名冲突抛 `ModuleConfigException` 的单元测试。

## 3. `system:init-admin` 控制台命令与移除旧 `.env` Seed 机制

- [x] 3.1 在 `backend/app/common/database/BaseTable.php` 新增 `protected static insertTrustedGetId()`，并在 `backend/app/module/system/table/UserTable.php` 新增 `insertSuperAdmin()` 受控静态写入方法（保持 `WRITABLE_COLUMNS` 严禁包含 `is_super_admin` 与 `session_version`），验证 PHPStan 自定义规则与 `ArchitectureTest` 全量通过。
- [x] 3.2 实现 `backend/app/module/system/command/InitAdminCommand.php`（`system:init-admin`）并在 `backend/app/module/system/module.php` 的 `commands` 字段显式声明：支持交互模式隐藏密码输入与二次确认、非交互 `--username`/`--nickname`/`--password-stdin`/`--password`、用户名与密码长度校验、同名启用超管幂等跳过、同名非启用/非超管报错中止、以及 `--reset-password` 事务排他锁更新密码递增 `session_version` 并同步吊销 Redis 活跃会话（Redis 故障时输出告警并返回非零退出码）；编写 Pest 单元测试（`Symfony\Component\Console\Tester\CommandTester`）覆盖全部交互、非交互、幂等、冲突、参数校验与应急重置分支。
- [x] 3.3 按文件系统安全规范将 `backend/database/seeds/SuperAdminSeeder.php` 与 `backend/tests/Unit/System/SuperAdminSeederTest.php` 移至根 `/temp/` 唯一隔离目录（保留 `backend/database/seeds/.gitkeep`），清理 `backend/.env.example` 中已废除的 `ADMIN_INIT_USERNAME` 与 `ADMIN_INIT_PASSWORD`，并更新 `backend/tests/Integration/SystemAuthAndUsersIntegrationTest.php` 使用 `db:migrate`/`db:status`/`db:rollback` 与 `system:init-admin`（含 `--reset-password` 同步吊销真实 Redis 会话与旧令牌失效）完成真实 MySQL + Redis 端到端集成验证。

## 4. 范围匹配门禁验收

- [x] 4.1 执行 OpenSpec 严格校验：`openspec validate console-db-and-admin-init --strict` 与 `openspec validate --all --strict` 确认零错误零警告。
- [x] 4.2 执行后端全量验收门禁：运行 `composer cs-fix`（仅本地整理）后执行 `composer cs-check`、`composer analyse`、`composer test` 及连接真实 MySQL + Redis 的 `TEST_DB_ENABLED=1 TEST_REDIS_ENABLED=1 composer test:integration`，并运行 `php backend/webman list` 核对 `db:*` 与 `system:init-admin` 全部就绪。
