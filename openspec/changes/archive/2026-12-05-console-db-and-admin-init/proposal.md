# Proposal

## Why

当前数据库迁移与填充仍需通过独立二进制 `vendor/bin/phinx` 手工执行，未接入 `webman/console` 统一命令行入口，且 `backend/phinx.php` 默认环境未兼容 `.env.example` 中的 `APP_ENV=local`；同时，首个超级管理员初始化依赖 `SuperAdminSeeder` 读取 `.env` 中的 `ADMIN_INIT_USERNAME` 与 `ADMIN_INIT_PASSWORD`，容易将一次性初始化明文密码长期滞留在服务器环境变量中。需要将 Phinx 迁移与填充命令统一集成至 `php webman db:*`，并将超级管理员初始化（含应急重置密码）收敛至 `php webman system:init-admin` 控制台命令，彻底消除 `.env` 滞留初始超管密码的安全隐患。

## What Changes

- **集成 Phinx 迁移与填充至 Webman Console（`backend/app/command/` & `backend/phinx.php`）**：
  - 直接薄继承 Phinx 原生 Symfony Console 命令类，在 `backend/app/command/` 提供 6 条统一前缀命令：`db:migrate`、`db:rollback`、`db:status`（避开 Webman 内置顶层 `status`）、`db:seed`、`db:make-migration`、`db:make-seed`，完整保留 Phinx 原生参数（`-e`、`-t`、`-d`、`-k`、`--dry-run`、`--fake`、`-s`、`-c`）与默认定位 `backend/phinx.php` 能力。
  - 修复 `backend/phinx.php` 环境解析逻辑，兼容 `APP_ENV=local`（映射至 `development` 环境），使开发环境下无需手工传 `-e development` 即可直接执行 `php webman db:migrate`。
- **扩展模块清单显式声明 CLI 命令（`backend/app/common/module/` & `backend/webman`）**：
  - 在 `ModuleRegistry` 与模块清单 `module.php` 中新增可选 `commands` 字段，启动期校验每个声明类存在、为非抽象 `Symfony\Component\Console\Command\Command` 子类且命令名全局不重复。
  - 更新 `backend/webman` CLI 入口，自动注册 `ModuleRegistry::instance()->commands()` 聚合的全部模块命令，保持业务模块命令高内聚在各自模块目录下。
- **以 `php webman system:init-admin` 取代 `SuperAdminSeeder`（`backend/app/module/system/` & `backend/app/common/database/`）**：
  - **BREAKING（超管初始化入口切换）**：在 `backend/app/module/system/command/InitAdminCommand.php` 实现 `system:init-admin` 命令并在 `system/module.php` 的 `commands` 显式声明；移除 `.env.example` 中的 `ADMIN_INIT_USERNAME` 与 `ADMIN_INIT_PASSWORD`，并将原 `backend/database/seeds/SuperAdminSeeder.php` 按安全规范移入隔离目录。
  - 支持交互式提示（默认用户名 `admin`、隐藏终端回显输入密码 + 二次确认、可选昵称）与非交互脚本模式（`--username`、`--nickname`、`--password-stdin` 或 `--password`；无交互且未传密码或密码不足 8 位时报错拒绝）。
  - 保持既有幂等与安全护栏（同名启用态超管已存在默认跳过；同名非启用或非超管账号存在时报错中止），并新增显式 `--reset-password` 选项用于线上忘密应急重置（在事务行锁内更新密码哈希并原子递增 `session_version`，提交后同步吊销该超管 Redis 活跃会话）。
  - 在 `BaseTable` 补充 `protected static insertTrustedGetId()`，仅供 `UserTable::insertSuperAdmin()` 内部显式写入超管记录，保持 `UserTable::WRITABLE_COLUMNS` 严禁表单越权写入 `is_super_admin`。

## Capabilities

### New Capabilities
<!-- 本次仅对既有能力规范做演进扩展，不新增独立 capability。 -->

### Modified Capabilities
- `backend/data-access`: 扩展 Phinx 配置兼容 `APP_ENV=local`，并新增经 `webman/console` 统一调用 `db:migrate`/`db:rollback`/`db:status`/`db:seed`/`db:make-migration`/`db:make-seed` 执行迁移与填充的能力契约。
- `backend/module-runtime`: 扩展模块清单 `module.php` 支持可选 `commands` 显式声明、启动期命令类与重名校验，以及由 `backend/webman` 统一注册模块 CLI 命令。
- `system/user-management`: 将首个超级管理员初始化契约由依赖 `.env` 变量的 `SuperAdminSeeder` 变更为 `php webman system:init-admin` 控制台命令（含交互隐藏输入、非交互参数/标准输入、幂等/冲突护栏及 `--reset-password` 应急重置）。

## Impact

- **后端模块与基座边界**：
  - **修改 `common/` 基座**：`backend/app/common/module/ModuleRegistry.php`（新增可选 `commands` 解析、完整性校验与聚合）、`backend/app/common/database/BaseTable.php`（新增 `protected static insertTrustedGetId()`）。保持 `common -> module` 零反向依赖。
  - **新增基座 CLI 命令**：`backend/app/command/{DbMigrateCommand,DbRollbackCommand,DbStatusCommand,DbSeedCommand,DbMakeMigrationCommand,DbMakeSeedCommand}.php`（Webman 原生自动发现），并将 `app/command` 纳入 `backend/phpstan.neon` 静态分析路径。
  - **修改 `system` 核心模块**：新增 `backend/app/module/system/command/InitAdminCommand.php`、`backend/app/module/system/module.php` 增加 `commands` 声明、`backend/app/module/system/table/UserTable.php` 增加 `insertSuperAdmin()`；不改变模块间 `requires`、对外 `api/` 门面或 `event/` 契约。
  - **移除旧 Seed 与环境变量**：按安全规范将 `backend/database/seeds/SuperAdminSeeder.php` 移入 `temp/` 隔离目录；清理 `backend/.env.example` 中 `ADMIN_INIT_USERNAME` 与 `ADMIN_INIT_PASSWORD`；更新 `backend/webman` 与 `backend/phinx.php`。
- **前端边界**：本次不涉及 `frontend/` 任何改动。
- **数据库迁移、响应契约、权限码与路由鉴权**：不修改 `sys_user` 表结构、HTTP 响应/分页契约、权限码或路由鉴权规则。
- **验收门禁**：需通过 `openspec validate console-db-and-admin-init --strict` 与后端全套门禁（`composer cs-check`、`composer analyse`、`composer test` 及真实 MySQL/Redis `composer test:integration`）。
