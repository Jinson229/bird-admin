# Proposal

## Why

随着管理后台业务模块（`system`、`ops` 及后续业务模块）与菜单层级逐步增长，用户仅靠展开左侧树形菜单寻找页面耗时较长。需要在管理后台顶栏右上角提供全局搜索入口并支持 `Ctrl+K`（macOS 兼容 `⌘+K`）快捷键快速唤出，一期聚焦“全局菜单检索与直达”，同时以显式分组结构为后续按需扩展更多搜索类型提供清晰演进起点。

## What Changes

- **顶栏右上角搜索触发入口（`AdminLayout`）**：
  - 在 `frontend/src/app/layouts/AdminLayout.tsx` 顶栏右上角（主题切换按钮左侧）新增紧凑搜索触发按钮（桌面端显示搜索图标、提示文案与平台自适应快捷键徽章 `Ctrl K` / `⌘K`，移动端自动收缩为紧凑图标按钮），点击或按快捷键唤出居中命令搜索弹窗。
- **居中命令搜索面板与显式分组搜索源（`frontend/src/common/search/`）**：
  - 基于现有官方 `Dialog`、`Input`、`MenuIcon` 原语零新增第三方依赖实现 `GlobalSearchDialog`：限定视口最大高度、固定顶部输入栏与底部提示栏并让结果列表独立滚动；支持 `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Esc` 全键盘导航、鼠标悬停同步高亮、无匹配 `role="status"` 空态，并在中文输入法组合态（`isComposing`）下跳过所有自定义方向键/起止键/回车拦截。
  - 定义显式、可静态追踪的同步分组搜索契约 `GlobalSearchProvider`（一期承载前端本地菜单检索，后续如需远程异步检索或非路由快捷命令再按需扩展契约）；一期内置 `MenuSearchProvider`，支持按页面标题、祖先目录链路与路由路径进行不区分大小写多词匹配，空输入默认按侧边栏顺序展示全部可访问菜单。
- **双层访问控制、实时状态协调与多标签/提交锁联动**：
  - 菜单数据源与左侧边栏同源且增加路由注册与权限校验：严格遵守 `user.menus` 优先与 `menus: []` 不回退静态注册表，仅保留已注册前端路由且当前用户具备访问权限的页面（避免搜出 403 或 404）；菜单刷新或权限变更后实时重建候选并安全协调高亮索引，选择执行前再次确认权限；退出/切号自动关闭并清空草稿。
  - 选中菜单跳转统一复用返回 `boolean` 的 `handleNavigateGuarded` -> `TabsProvider.navigateGuarded()`，仅在导航放行时关闭面板，严格遵守提交锁与滚动保存；公开页（`/login`）与存在实际打开态的其他业务模态弹窗时禁止 `Ctrl+K` 叠加唤出。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `frontend/admin-shell`: 扩展后台壳层顶栏提供全局菜单搜索触发入口、`Ctrl+K`/`⌘+K` 快捷键唤出与防冲突保护、同源权限/已注册路由双重过滤、实时状态协调、视口滚动约束、全键盘与输入法保护以及与多标签/提交锁联动的能力。

## Impact

- **受影响前端模块与边界**：
  - **新增公共能力（`frontend/src/common/search/`）**：`types.ts`（显式同步分组搜索契约）、`menuSearch.ts`（纯函数菜单索引构建、权限/已注册路由校验与多词匹配）、`GlobalSearchDialog.tsx`（居中命令搜索弹窗、视口滚动布局与快捷键管理）。仅依赖 `@/common/*`、`@/components/ui/*` 与外部图标库，严守 ESLint 6 类边界。
  - **更新壳层布局（`frontend/src/app/layouts/AdminLayout.tsx`）**：顶栏右上角挂载触发按钮与 `GlobalSearchDialog`，将 `handleNavigateGuarded` 明确返回 `boolean` 并透传当前导航菜单源、已注册路由与权限检查函数。
  - **业务模块零改动**：不修改 `src/modules/*` 业务代码，不新增第三方依赖（如 `cmdk` 或拼音库）。
- **后端与数据库影响**：
  - 后端模块、`requires` 依赖、`api/` 门面、`event/` 契约、数据库迁移、API 路由、权限码与响应/分页契约均**无变更**。
- **验收门禁**：纯前端变更，须通过 `openspec validate frontend-global-menu-search --strict`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、隔离目录 Rsbuild 生产构建，以及真实浏览器手工/E2E 验收（快捷键、中文输入法、焦点恢复与大量菜单滚动）。
