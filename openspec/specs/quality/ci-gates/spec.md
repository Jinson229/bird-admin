# quality/ci-gates Specification

## Purpose

定义后端、前端、容器运行环境与 OpenSpec 规范的自动化质量与架构门禁行为，将代码风格、静态类型、常驻内存与无 ORM 铁律、AST 级前后端跨模块边界、真实 MySQL 集成测试以及闭合的 CI 阻断策略固化为可重复执行的机器检查。

## Requirements

### Requirement: 后端代码风格只检门禁与静态分析
后端工具链 MUST 提供本地自动格式化命令（`composer cs-fix`）、只检不改的风格检查命令（`composer cs-check`）与静态类型分析命令（`composer analyse`），且格式化与静态分析规则不得自动引入 `readonly` 并须拦截类型违规、禁用 `readonly` 及原始查询构建器直接写入。

#### Scenario: 后端代码满足风格与静态分析要求
- **WHEN** 在 `backend/` 目录依次执行 `composer cs-check` 与 `composer analyse`
- **THEN** 两个命令均以退出码 `0` 通过且不修改工作区文件

#### Scenario: 代码包含 readonly、类型缺陷或绕过表写入时门禁失败
- **WHEN** 后端源码引入 `readonly` 类/属性、存在 PHPStan 报告的类型错误，或通过 `XxxTable::query()->update(...)` 绕过受控写方法
- **THEN** `composer analyse` 返回非零退出码并定位到具体文件与行号

### Requirement: 后端 AST 级架构测试与真实 MySQL 集成测试
后端测试套件 MUST 提供快速单元与 AST 级架构测试（`composer test`）以及真实 MySQL 集成测试（`composer test:integration`），自动拦截全部后端铁律与全限定类名跨模块绕过，并合理豁免框架自带监控进程、CLI 命令与测试回调。

#### Scenario: 检测到违禁 ORM、硬编码 Db::table 或原始 Builder 写入
- **WHEN** 业务代码继承 `support\Model`、在 `BaseTable` 之外直接调用 `Db::table()`、绕过受控写方法直接调用 Builder 写方法，或绕过 `TransactionManager` 在模块内直调事务方法
- **THEN** 执行 `composer test` 时架构测试失败并指出违规文件与位置

#### Scenario: 检测到 Controller 碰表、请求路径禁令或 FQCN 跨模块绕过
- **WHEN** 控制器直接依赖 `*Table`、业务代码在请求路径使用 `exit`/`die`/`echo`/`dd` 或超全局变量，或模块代码以全限定类名引用未声明依赖模块及对方内部目录
- **THEN** 执行 `composer test` 时 AST 级架构测试失败并阻止合入

#### Scenario: 框架自带监控进程不被误报
- **WHEN** 架构测试扫描后端目录且仓库保留 Webman 默认进程文件（如 `app/process/Monitor.php`）
- **THEN** 架构测试正确豁免框架自带进程适配器并通过验收

### Requirement: 后端容器运行环境与 PHP 8.5 依赖一致
项目容器构建定义 MUST 升级至 PHP 8.5+ 并安装后端运行与连接池所需的全部 PHP 扩展，确保容器环境满足 `composer.json` 平台要求且 Webman 进程可正常启动。

#### Scenario: 容器镜像满足平台依赖并可正常启动
- **WHEN** 基于 `backend/Dockerfile` 构建镜像并校验 PHP 版本、必需扩展与 `composer check-platform-reqs`
- **THEN** 容器内 PHP 版本不低于 `8.5`，必需扩展均已加载且平台校验与服务启动检查通过

### Requirement: 前端类型检查、模块边界防环、交互测试与构建门禁
前端工具链 MUST 提供 `pnpm typecheck`、`pnpm lint`、`pnpm test` 与 `pnpm build` 四项门禁命令，严格拦截 `any` 类型、`src/common/*` 反向引用 `src/modules/*`、`src/components/ui/*` 耦合业务、模块循环依赖，并独立分类 `src/modules/index.ts` 装配入口以放行合法模块公共导出同时拦截深路径导入。

#### Scenario: 合法前端代码与模块装配入口通过全部前端门禁
- **WHEN** `src/modules/index.ts` 仅引用各模块的 `index.ts` 公开导出，并在 `frontend/` 目录依次执行 `pnpm typecheck`、`pnpm lint`、`pnpm test` 与 `pnpm build`
- **THEN** 四个命令均以退出码 `0` 通过并生成可部署的构建产物

#### Scenario: 装配入口或模块发生深路径导入或循环引用时 Lint 拦截
- **WHEN** `src/modules/index.ts` 或模块代码导入某模块的非 `index.ts` 内部深路径、或 `src/common/` 引用 `src/modules/`、或出现模块循环引用
- **THEN** `pnpm lint` 返回非零退出码并报告对应边界或循环依赖规则违规

### Requirement: 闭合 CI 流水线、锁文件校验与稳定聚合检查
仓库 CI 工作流 MUST 锁定 OpenSpec CLI 版本并执行 `openspec validate --all --strict`，强制校验双端锁文件与可复现安装，在涉及共享 API 契约或公共配置变更时自动同时运行双端门禁与 MySQL 集成测试，并输出唯一稳定的 `ci-gate` 总聚合状态供分支保护设为必需检查。

#### Scenario: 后端变更触及共享 HTTP 或路由契约时联动验证双端门禁
- **WHEN** Pull Request 仅修改 `backend/app/common/http/`、`backend/app/common/exception/`、`backend/app/module/*/api/` 或 `openspec/` 等共享契约路径
- **THEN** CI 同时执行 OpenSpec 严格校验、后端门禁（含真实 MySQL 集成测试）以及前端全套门禁（`typecheck`/`lint`/`test`/`build`）

#### Scenario: 路径过滤跳过单端任务时总聚合检查保持确定性
- **WHEN** Pull Request 仅修改不涉及共享契约的单端文件导致另一端任务被跳过
- **THEN** 已执行的全部门禁任务均通过时 `ci-gate` 返回成功，任一必需任务失败或被取消时 `ci-gate` 返回失败并阻断合并

### Requirement: 真实 Redis 集成测试与隔离键空间 CI 门禁
后端集成验收与 CI 流水线 MUST 在执行后端门禁时提供真实 Redis 服务容器（与真实 MySQL 并行就绪），使用独立测试数据库与带随机/专属前缀的隔离测试键空间运行会话续期、全量吊销、原子限流与双连接数据库并发集成测试，并在测试结束后精准清理测试前缀键。

#### Scenario: CI 后端门禁连接真实 MySQL 与 Redis 完成集成验证
- **WHEN** CI 触发 `backend-gates` 运行 `composer test:integration`
- **THEN** 流水线启动健康检查就绪的 MySQL 8 与 Redis 7 服务容器，验证真实 Redis 下的令牌续期、索引维护与清理、独立锁限流、存储故障与恢复以及真实双 MySQL 连接并发护栏，全部通过后才允许 `ci-gate` 通过

#### Scenario: 集成测试使用隔离键空间且不污染其他 Redis 数据库
- **WHEN** 本地或 CI 环境在非空 Redis 实例上执行 `composer test:integration`
- **THEN** 测试仅读写独立 `TEST_REDIS_DATABASE` 与专属测试键前缀，结束后仅清理该测试前缀下的键，不执行全局清空命令
