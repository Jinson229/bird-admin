# bird-admin

前后端分离的单仓模块化管理后台。

## 技术栈

- **后端（`backend/`）**：PHP 8.5+、Webman 2.x（Workerman 常驻内存）、`webman/database`（静态无状态 `BaseTable` + Query Builder，禁用 ORM）、`webman/redis`、`webman/validation`、Phinx、PHP-CS-Fixer、PHPStan、Pest。
- **前端（`frontend/`）**：React 19、TypeScript（`strict`）、Rsbuild 2.x、Tailwind CSS v4、shadcn/ui、TanStack Query、React Router、React Hook Form + Zod、ESLint（6 类模块边界 + `no-cycle`）、Vitest、pnpm。
- **规范管理（`openspec/`）**：OpenSpec 规范驱动开发（`openspec/config.yaml` + `openspec/specs/`）。

## 目录结构

```text
bird-admin/
├── backend/
│   ├── app/command/          # 基座级 Webman Console 命令（db:migrate / rollback / status / seed / make-*）
│   ├── app/common/           # Layer 0 后端共享基座（HTTP / 鉴权 / BaseTable / 事务 / EventBus / ModuleRegistry）
│   ├── app/module/           # 业务与核心模块目录（module.php + {controller,service,table,validator,api,event,listener,command}）
│   ├── config/               # Webman 环境变量驱动配置与显式路由（禁用默认路由）
│   ├── database/             # Phinx 数据库迁移（migrations/）与填充（seeds/）
│   ├── phpstan/rules/        # 自定义 PHPStan 规则（禁 readonly、禁原始 Builder 写入、禁直调连接/事务）
│   └── tests/                # Pest 单元 / 特性 / AST 架构 / 真实 MySQL + Redis 集成测试
├── frontend/
│   ├── src/app/              # 应用壳层（AdminLayout / router / AppProviders）
│   ├── src/common/           # 前端共享基座（HTTP Client / AuthProvider / 权限守卫 / 模块注册表 / Hooks）
│   ├── src/components/ui/    # shadcn/ui 原语组件
│   ├── src/modules/          # 业务模块目录与统一装配入口 index.ts
│   └── tests/                # Vitest + RTL 交互与 ESLint 边界测试
├── openspec/                 # 项目规范与已归档变更记录
├── scripts/ci/               # CI 变更范围分类与总聚合门禁脚本
└── .github/workflows/ci.yml  # GitHub Actions 自动化门禁（Required Check: CI Gate (Required)）
```

## 快速开始

### 后端

```bash
cd backend
cp .env.example .env
composer install
php webman db:migrate           # 执行数据库迁移（兼容 APP_ENV=local）
php webman system:init-defaults # 幂等创建默认根部门并自动同步全模块路由权限菜单（可单独执行 system:sync-menus）
php webman system:init-admin    # 交互式初始化首个超级管理员（隐藏输入密码）
php start.php start
```

健康探针：`GET http://127.0.0.1:8787/api/v1/health`

### 前端

```bash
cd frontend
cp .env.example .env
pnpm install
pnpm dev
```

开发服务器默认将 `/api` 同源代理至 `http://127.0.0.1:8787`。

## 质量门禁

```bash
# OpenSpec 规范校验
openspec validate --all --strict

# 后端门禁
cd backend
composer validate --strict
composer cs-check
composer analyse
composer test
# 配置隔离测试库 TEST_DB_ENABLED=1 与 TEST_REDIS_ENABLED=1 后运行真实 MySQL + Redis 集成测试：
# TEST_DB_ENABLED=1 TEST_REDIS_ENABLED=1 composer test:integration

# 前端门禁
cd frontend
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
