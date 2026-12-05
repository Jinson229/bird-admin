# Design

## Context

本变更实现将 Phinx 数据库迁移/填充集成至 `webman/console` 统一命令行入口，并将首个超级管理员初始化与应急重置收敛到 `php webman system:init-admin` 命令，动机与范围参见 `proposal.md`，行为契约参见 `specs/backend/data-access/spec.md`、`specs/backend/module-runtime/spec.md` 与 `specs/system/user-management/spec.md`。

当前代码基座与框架事实：
- `backend/webman` 基于 `Webman\Console\Command`（继承 `Symfony\Component\Console\Application`），启动时自动 `chdir(__DIR__)`、加载 `.env` 与 `support/bootstrap.php`（执行 `ModuleBootstrap`），并自动扫描 `backend/app/command/`。
- `robmorgan/phinx` 的全部命令（`Migrate`、`Rollback`、`Status`、`Create`、`SeedRun`、`SeedCreate`）本身即是标准 `Symfony\Component\Console\Command\Command` 子类；但 Webman 顶层已占用 `php webman status`（查看 Worker 状态）。
- `backend/phinx.php` 当前以 `Env::string('APP_ENV', 'development')` 作为 `default_environment`，而 `.env.example` 默认 `APP_ENV=local`，直接运行不带 `-e` 的迁移命令会因缺少 `local` 环境配置报错。
- `UserTable::WRITABLE_COLUMNS` 刻意排除了 `is_super_admin` 与 `session_version` 以防 HTTP 表单越权提权；且 `ForbidRawBuilderWriteRule` 与 `AstArchitectureInspector` 仅允许 `BaseTable` 内部调用底层写方法。

## Goals / Non-Goals

**Goals:**
- 通过极薄子类直接继承 Phinx 原生 Symfony Command，向 `php webman` 注册 6 条 `db:*` 命令，100% 复用 Phinx 原生参数、输出与退出码，零重复造轮子。
- 修复 `backend/phinx.php` 对 `APP_ENV=local` 的环境映射兼容性。
- 扩展 `ModuleRegistry` 与 `module.php` 支持可选 `commands` 显式声明及启动期完整性校验，使业务模块命令高内聚在 `app/module/<module>/command/` 内。
- 以 `php webman system:init-admin`（交互隐藏输入 + 非交互 `--password-stdin`/`--password` + `--reset-password`）取代依赖 `.env` 的 `SuperAdminSeeder`，消除 `.env` 留存明文初始密码的风险。

**Non-Goals:**
- 不修改 `frontend/` 任何文件，不修改 `sys_user` 表结构、HTTP 路由、权限码或响应契约。
- 不自造迁移执行器或自定义命令行解析框架；不引入 `readonly` 修饰符、ORM 或魔术方法代理。

## Decisions

### 1. Phinx 集成进 Webman Console（`backend/app/command/`）

- **命令清单（6 条 `db:*` 前缀，避开 Webman 顶层 `status`）**：
  - `DbMigrateCommand`（`db:migrate`）→ `extends Phinx\Console\Command\Migrate`
  - `DbRollbackCommand`（`db:rollback`）→ `extends Phinx\Console\Command\Rollback`
  - `DbStatusCommand`（`db:status`）→ `extends Phinx\Console\Command\Status`
  - `DbSeedCommand`（`db:seed`）→ `extends Phinx\Console\Command\SeedRun`
  - `DbMakeMigrationCommand`（`db:make-migration`）→ `extends Phinx\Console\Command\Create`
  - `DbMakeSeedCommand`（`db:make-seed`）→ `extends Phinx\Console\Command\SeedCreate`
- **薄复用策略**：
  - 提供极薄 `PhinxConfigOptionTrait`（位于 `backend/app/command/PhinxConfigOptionTrait.php`）：在 `configure()` 中为每个 Phinx 子类补挂 `--configuration`（`-c`）选项（Phinx 原本由独立 `PhinxApplication` 注册该全局选项），并在 `locateConfigFile()` 未显式传 `-c` 时默认返回 `base_path('phinx.php')`，确保无论从仓库根目录还是 `backend/` 执行都能稳定定位配置文件。
  - 每个具体命令类仅 ~15 行，通过 `#[AsCommand(name: 'db:...', description: '...')]` 声明命令名并调用 `parent::configure()`，其余执行逻辑、参数（`-e`/`-t`/`-d`/`-k`/`--dry-run`/`--fake`/`-s`）与输出完全委托 Phinx 原生实现。
- **兼容 `APP_ENV=local`（`backend/phinx.php`）**：
  - 在 `backend/phinx.php` 解析 `APP_ENV`：当值为 `'local'` 或 `'dev'` 时自动映射为 `'development'`，仅当命中已定义环境键（`'development'`、`'testing'`、`'production'`）时直接使用，否则兜底 `'development'`。
- **静态分析覆盖**：
  - 将 `app/command` 加入 `backend/phpstan.neon` 的 `paths`，确保全部 CLI 命令同样接受 PHPStan level 6 及自定义规则（禁 `readonly`、禁原始 Builder 写入）检查。
- **替代方案与取舍**：曾考虑在 `app/command/` 写单一包装器手动调用 `Phinx\Migration\Manager`，但会丢失 `--dry-run`/`--fake`/`-d`/`-k` 等大量原生能力且增加重复封装；直接薄继承 Phinx 原生 Symfony Command 既简洁又忠实于“优先复用框架/官方组件原生能力”的原则。

### 2. 模块清单扩展 `commands` 与启动期校验（`ModuleRegistry` + `backend/webman`）

- **`module.php` 契约扩展**：
  - `ModuleManifest` 新增可选字段 `'commands' => list<class-string>`（未声明时默认 `[]`，向后兼容所有既有模块清单与测试夹具）。
- **启动期 fail-fast 完整性校验**（`ModuleRegistry::validateCommands()`）：
  - 校验每条声明的 `$commandClass` 为非空字符串、类存在（`class_exists`）、非抽象（`!$ref->isAbstract()`）且继承 `Symfony\Component\Console\Command\Command`；
  - 从 `#[AsCommand]` 注解或 `Command::getDefaultName()` 提取规范命令名，若缺失命令名或与另一模块声明的命令重名，立即抛出 `ModuleConfigException`。
- **CLI 入口注册**（`backend/webman`）：
  - 在 `backend/webman` 自动扫描 `app/command/` 后，追加显式循环注册 `ModuleRegistry::instance()->commands()`（经 `$cli->createCommandInstance($commandClass)` 由容器实例化，与 Webman 原生命令注册路径完全一致）。
  - 注意：`backend/webman` 对 `start/stop/reload/status/...` 进程控制子命令跳过 `support/bootstrap.php`（不启动业务引导），仅在执行业务/数据库/模块 CLI 命令或 `list` 时加载 `ModuleRegistry`，保持原有进程控制行为不受影响。

### 3. `php webman system:init-admin` 命令设计与受控超管写入

- **归属与注册**：
  - 实现文件：`backend/app/module/system/command/InitAdminCommand.php`；在 `backend/app/module/system/module.php` 的 `commands` 字段显式声明 `InitAdminCommand::class`。
  - 遵循 `BaseTable` 写入铁律：在 `backend/app/common/database/BaseTable.php` 新增 `protected static function insertTrustedGetId(array $data): int`（仅供子类受控系统方法调用，业务层与控制器不可见，且满足 `ForbidRawBuilderWriteRule` 与 AST 架构测试）；在 `backend/app/module/system/table/UserTable.php` 新增显式静态方法 `insertSuperAdmin(string $username, string $passwordHash, string $nickname, string $nowDb): int`，保持 `UserTable::WRITABLE_COLUMNS` 严禁包含 `is_super_admin` 与 `session_version`。
- **CLI 选项与交互流**：
  - 命令名：`system:init-admin`
  - 选项：
    - `--username`（`-u`，可选）：登录名（交互模式默认 `admin`，非交互未传也默认 `admin`，规范化 `strtolower(trim(...))`，校验 `^[a-z0-9_-]{3,64}$`）
    - `--nickname`（可选）：昵称（默认 `'Super Admin'`，长度 1..64）
    - `--password-stdin`（无值标志）：从输入流（支持单测注入流或默认 `STDIN`）读取单行密码并去除末尾换行符，避免明文密码出现在命令行参数与进程列表中
    - `--password`（可选）：显式命令行密码（若同时传入 `--password` 与 `--password-stdin` 直接报错拒绝）
    - `--reset-password`（无值标志）：显式启用应急重置模式，重置已有启用态超管密码并吊销其全部在线会话
  - 交互模式隐藏输入：当 `$input->isInteractive()` 且未通过 `--password`/`--password-stdin` 提供密码时，使用 Symfony `QuestionHelper` 两次提问（设置 `setHidden(true)` 与 `setHiddenFallback(false)` 防止无 TTY 时明文回显）；校验长度 8..64 且两次一致。非交互模式下未提供密码直接输出错误并返回 `Command::FAILURE`。
  - 严禁从 `.env` 读取 `ADMIN_INIT_USERNAME` 或 `ADMIN_INIT_PASSWORD`。
- **幂等、冲突与应急重置事务语义**：
  - **首次创建 / 默认模式（无 `--reset-password`）**：
    - 事务内查同名记录：不存在则经 `UserTable::insertSuperAdmin(...)` 写入 `is_super_admin = 1`、`status = 1`、`session_version = 1`、`dept_id = null`（捕获唯一索引并发冲突 `1062` 给出清晰提示）；
    - 已存在且 `is_super_admin === 1 && status === 1` → 输出跳过信息并返回 `Command::SUCCESS`（幂等）；
    - 已存在但 `is_super_admin !== 1 || status !== 1` → 输出冲突错误并返回 `Command::FAILURE`（绝不静默跳过或隐式提权）。
  - **应急重置模式（`--reset-password`）**：
    - 事务内经 `UserTable::findByIdForUpdate($id)` 排他行锁核对目标存在且为启用态超级管理员（否则报错返回 `Command::FAILURE`）；
    - 调用 `UserTable::incrementSessionVersion($id, $nowDb, [UserTable::PASSWORD_HASH => password_hash($password, PASSWORD_DEFAULT)])` 原子更新密码与递增 `session_version`；
    - 事务提交后同步调用 `RedisSessionStore::revokeAllForUser($id)` 吊销该超管全部活跃会话；若 Redis 暂不可用抛 `ServiceUnavailableException`，命令输出明确警告（告知数据库密码与 `session_version` 已更新、旧令牌按数据库权威版本已立即拒绝，但 Redis 即时清理失败）并返回 `Command::FAILURE`。
- **清理旧机制（按文件系统安全规范隔离移动）**：
  - 将 `backend/database/seeds/SuperAdminSeeder.php` 与 `backend/tests/Unit/System/SuperAdminSeederTest.php` 移动至根 `/temp/quarantine-...` 唯一隔离目录（不永久删除）；
  - 移除 `backend/.env.example` 中的 `ADMIN_INIT_USERNAME` 与 `ADMIN_INIT_PASSWORD` 配置项；
  - 保留 `backend/database/seeds/.gitkeep` 供后续 `php webman db:seed` 使用。

## Risks / Trade-offs

- **[CLI 模式下通过 `--password` 传参可能留在 shell 历史或 `ps` 输出]** → 优先推荐交互模式（隐藏回显）或自动化场景使用 `--password-stdin` 管道输入，并在命令 help 文案中显式提醒不要在生产多用户环境明文传 `--password`。
- **[`backend/webman` 启动加载 `ModuleBootstrap` 时要求数据库连接配置无语法错]** → 仅在非 `start/stop/reload/status` 命令时执行 `support/bootstrap.php`（Webman 原生行为），且 `ModuleRegistry` 仅加载 PHP 清单文件不连接 MySQL/Redis，因此无数据库时执行 `php webman list`、`db:make-migration` 等命令不受任何影响。
- **[`--reset-password` 遇 Redis 临时不可用时数据库已提交但命令返回非零]** → 明确告知运维“DB 密码与版本已提交、Redis 清理失败”，且由于鉴权以数据库 `session_version` 为权威依据（C1 已保障），旧令牌绝不会复活，运维恢复 Redis 后可按需重试或自然淘汰。

## Migration Plan

1. 更新 `backend/phinx.php`、`backend/app/command/`、`backend/app/common/`、`backend/app/module/system/`、`backend/webman` 与 `backend/.env.example`，将旧 `SuperAdminSeeder.php` 与 `SuperAdminSeederTest.php` 移入 `/temp/` 隔离目录。
2. 运维/开发流程切换：
   - 迁移与状态检查改用 `php webman db:migrate`、`php webman db:status`、`php webman db:rollback`、`php webman db:seed`；
   - 初始化或重置超级管理员改用 `php webman system:init-admin`（交互隐藏输入密码，或 `--no-interaction --username=... --password-stdin`）；
   - 清理本地与生产 `.env` 中已废除的 `ADMIN_INIT_USERNAME` / `ADMIN_INIT_PASSWORD` 环境变量。
3. 回滚策略：切回代码并将隔离目录中旧 `SuperAdminSeeder.php` 移回原路径即可恢复，不涉及任何数据库表结构变更或数据损失。
