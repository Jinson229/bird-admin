# Design

## Context

`bird-admin` 前端壳层（`frontend/src/app/layouts/AdminLayout.tsx`）已完成多级动态菜单（`AuthMenuNode`）、多标签与纯页面标题（`TabsProvider`）、独立 `<main>` 滚动容器以及统一提交锁（`navigateGuarded` / `isTabLocked`）。当前顶栏右上角仅包含主题切换按钮，尚未提供快捷全局搜索入口。

本变更在一期聚焦「顶栏搜索入口 + `Ctrl+K`/`⌘+K` 居中命令面板 + 菜单检索直达」，零新增第三方依赖（复用 `@base-ui/react` 官方 `Dialog`、`Input`、`Button` 与 `MenuIcon`），采用显式分组搜索源结构组织一期菜单检索，为后续按需扩展更多前端搜索源提供清晰演进起点。

## Goals / Non-Goals

**Goals:**

- 在顶栏右上角新增紧凑搜索触发按钮（桌面展示快捷键提示，窄屏收缩为图标），支持 `Ctrl+K` / `⌘+K` 唤出与切换关闭。
- 复用现有官方 UI 原语实现有视口高度上限与独立结果滚动区的居中命令搜索面板，完整支持 `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Esc` 键盘操作、鼠标悬停高亮同步、无匹配 `role="status"` 空态与全键位中文输入法 `isComposing` 保护。
- 菜单搜索数据与侧边栏同源并执行「已注册前端路由 + 当前用户权限」双重过滤，严守 `menus: []` 不回退静态注册表，菜单/权限刷新实时重建并安全协调高亮索引，退出/切号自动清理。
- 所有跳转统一经返回 `boolean` 的 `handleNavigateGuarded` -> `TabsProvider.navigateGuarded()` 执行，严格遵守提交锁与滚动位置保存。

**Non-Goals:**

- 一期不接入后端远程异步搜索接口、不搜索管理员/角色/日志等业务数据记录、不提供非路由快捷命令动作（后续如引入异步搜索或非路由命令，再按需演进 `GlobalSearchProvider` 支持异步加载态与自定义动作回调）。
- 一期不引入 `cmdk`、`pinyin-pro` 等新第三方依赖（暂不做拼音/首字母匹配）。
- 不改动任何后端代码、数据库表或权限码。

## Decisions

### 1. 显式分组搜索契约（`frontend/src/common/search/types.ts`）

```ts
export interface GlobalSearchItem {
  readonly id: string;
  readonly title: string;
  /** 祖先目录链路展示文案，如 "系统管理 / 管理员管理" */
  readonly breadcrumb: string;
  readonly path: string;
  readonly icon?: string | null;
  /** 供匹配检索的归一化关键词（页面标题 + 祖先目录 + 路由路径） */
  readonly searchText: string;
}

export interface GlobalSearchGroup {
  readonly providerId: string;
  readonly label: string;
  readonly items: readonly GlobalSearchItem[];
}

/** 一期同步分组搜索提供者契约（显式 props 传入，严禁全局隐式事件总线或 Proxy 黑盒）。 */
export interface GlobalSearchProvider {
  readonly id: string;
  readonly label: string;
  readonly search: (query: string) => readonly GlobalSearchItem[];
}
```

### 2. 同源菜单索引构建、双重路由/权限校验与多词匹配（`frontend/src/common/search/menuSearch.ts`）

- 纯函数 `buildMenuSearchItems(options: { userMenus?: readonly AuthMenuNode[]; staticMenus: readonly MenuItemDefinition[]; routes: readonly AppRouteDefinition[]; hasPermission: (code?: string) => boolean }): readonly GlobalSearchItem[]`：
  - 建立 `routeByNormalizedPath = Map<string, AppRouteDefinition>`；
  - 辅助函数 `isAccessibleRegisteredRoute(normalizedPath, menuPermissionCode)`:
    1. 根路径 `'/'` 恒允许（内置「控制台」）；
    2. 非根路径必须存在于 `routeByNormalizedPath` 中（未注册前端路由直接过滤，杜绝搜出 404）；
    3. 必须同时满足 `hasPermission(matchedRoute.permission)` 与 `hasPermission(menuPermissionCode)`（即使后端下发 `permission_code: null` 的页面菜单，只要前端路由声明了 `permission` 而当前用户无权，仍被严格过滤，杜绝搜出 403！）；
  - 首项固定放入内置「控制台」（`/`、`LayoutDashboard`）；
  - 若 `userMenus !== undefined`（含 `menus: []`）：递归遍历 `userMenus`，沿途累加祖先目录标题数组 `ancestors`：
    - 目录节点（`type === 1`）：仅向下递归并把 `node.title` 推入 `ancestors`，不生成独立跳转项；
    - 页面节点（`type === 2`）：校验安全相对路径（单 `/` 开头，拒绝 `//` 与 `\`），经 `normalizeRoutePath` 规范化后通过 `isAccessibleRegisteredRoute()` 校验并按路径去重，生成 `GlobalSearchItem`（`breadcrumb = [...ancestors, node.title].join(' / ')`、`icon = node.icon ?? matchedRoute.icon ?? null`、`searchText = [...ancestors, node.title, normalizedPath].join(' ').toLowerCase()`）；
    - 当 `userMenus` 为空数组 `[]` 时仅返回「控制台」，绝不回退 `staticMenus`。
  - 若 `userMenus === undefined`：遍历 `staticMenus` 并同样经 `isAccessibleRegisteredRoute()` 校验去重生成条目。
- 纯函数 `filterMenuSearchItems(items, rawQuery)`：
  - 将 `rawQuery.trim().toLowerCase()` 按空白切分为词元数组 `tokens`，仅返回 `item.searchText` 同时包含全部词元的条目（空查询原序返回全量条目）：
    - 单搜标题（如 `管理员`）命中对应页面；
    - 单搜目录名（如 `运维`）命中该目录下所有有权已注册页面；
    - 单搜路径（如 `users`）仅命中路径含 `users` 的对应页面；
    - 多词组合（如 `ops logs` 或 `系统 角色`）精确取交集。

### 3. 实时协调高亮、视口滚动布局与快捷键边界保护（`frontend/src/common/search/GlobalSearchDialog.tsx`）

- **实时重建与安全高亮协调（零 `set-state-in-effect`）**：
  - `AdminLayout` 使用 `useMemo` 基于 `user?.menus`、`user?.permissions`、`user?.isSuperAdmin`、`registry`、`hasPermission` 实时生成 `MenuSearchProvider`；
  - `GlobalSearchDialog` 仅保存 `selectedItemId: string | null`（或 `activeIndex`）并在渲染期派生 `effectiveIndex`：若当前高亮项仍在过滤结果中则保持其位置，若因搜索词变化、菜单删减或权限刷新导致原高亮项消失或越界则自动安全回退到 `0`（结果为空时为 `-1`，同时移除 `aria-activedescendant`）；
  - 认证会话切换（`sessionEpoch` 变化）时自动关闭面板并清空草稿；选中跳转执行前再次经 `canAccessPath(item.path)` 二次校验当前权限。
- **弹窗视口尺寸与独立滚动约束**：
  - `DialogContent` 采用 `flex max-h-[min(75vh,560px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg`；
  - 顶部搜索输入栏 `shrink-0 border-b` 固定可见；
  - 中间结果列表容器 `min-h-0 flex-1 overflow-y-auto p-2`（`role="listbox"`）独立纵向滚动；
  - 底部键盘操作提示栏 `shrink-0 border-t` 固定可见；无匹配结果时渲染带 `role="status"` 的空态视图。
- **快捷键防冲突与全键位输入法保护**：
  - 全局 `keydown` 仅挂载于已认证 `AdminLayout`（公开 `/login` 等不挂载）：响应 `(event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k'` 且 `!event.isComposing && !event.repeat`；
  - 面板已打开时再按直接 `preventDefault()` 并关闭；
  - 面板未打开时，检测是否存在**实际处于打开态**的其他模态对话框：
    `hasOpenExternalModalDialog()` 检查页面上 `[role="dialog"], [role="alertdialog"]` 节点，仅将未带 `hidden`、`data-closed`、且非 `aria-hidden="true"` 且非自身搜索弹窗的可见打开态对话框视为冲突（兼容 Base UI 卸载延迟/残留隐藏节点）；无冲突时 `preventDefault()` 并打开；
  - 输入框 `onKeyDown` 中，当 `event.nativeEvent.isComposing || event.keyCode === 229` 时，**统一跳过 `ArrowDown`、`ArrowUp`、`Home`、`End`、`Enter` 的全部自定义逻辑**，彻底避免干扰中文输入法选词；
  - 面板关闭后交由 Base UI `Dialog` 恢复打开前焦点（或快捷键唤出时返回原触发/活动元素）。
- **返回 `boolean` 的统一带锁导航衔接（`AdminLayout.tsx`）**：
  - 将 `AdminLayout.tsx` 中 `handleNavigateGuarded(targetPath: string): boolean` 明确返回导航是否放行（调用 `tabsCtx.navigateGuarded(targetPath)` 并透传其 `boolean` 结果，无 `tabsCtx` 时导航后返回 `true`）；
  - `GlobalSearchDialog` 选中某项调用 `onSelectPath(item.path)`，仅返回 `true` 时关闭弹窗并清空输入，返回 `false`（被提交锁拦截）时保持提示可见不假装跳转完成。

## Risks / Trade-offs

- **[仅靠 DOM 属性判定活跃业务弹窗]** → 统一检测 Base UI `Dialog`/`AlertDialog` 的打开态与可见性（排除 `hidden`、`data-closed`、`aria-hidden="true"`），避免已关闭残留 DOM 误拦 `Ctrl+K`。
- **[异步/远程搜索与非路由命令的二期演进]** → 一期保持同步纯函数 `GlobalSearchProvider` 避免过度设计，二期接入远程接口或非路由动作时可扩展 `isLoading`/`onExecute` 与取消信号。
- **[jsdom 无法完全等价真实浏览器 IME 与浏览器快捷键]** → 自动化测试覆盖核心逻辑与交互状态机，同时在 `tasks.md` 纳入真实浏览器验收任务验证 `Ctrl+K` 拦截、中文输入法组合态、焦点恢复与大量菜单滚动。

## Migration Plan

1. 在 `frontend/src/common/search/` 新增 `types.ts`、`menuSearch.ts`、`GlobalSearchDialog.tsx`。
2. 在 `frontend/src/app/layouts/AdminLayout.tsx` 将 `handleNavigateGuarded` 返回值改为 `boolean`，在顶栏右上角挂载触发按钮与 `GlobalSearchDialog`。
3. 编写纯函数测试、jsdom 端到端交互测试并执行全量前端门禁、隔离构建与真实浏览器验收；无后端或数据库迁移，回滚仅需回退前端产物。
