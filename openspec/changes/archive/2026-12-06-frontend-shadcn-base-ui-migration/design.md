# Design

## Context

参见 `proposal.md` 的背景说明。本次变更为纯前端架构与组件标准化升级（不涉及 `backend/` 代码、Phinx 数据库迁移、HTTP 契约或权限码变更）。

当前前端基于 React 19、TypeScript（`strict: true`、`noUncheckedIndexedAccess: true`）、Rsbuild 2.x、Tailwind CSS v4、TanStack Query v5、React Hook Form + Zod 与 pnpm，并由 `frontend/eslint.config.js` 强制执行 6 层依赖边界（`ui` / `common` / `module` / `modules-root` / `app` / `styles`）与 `import-x/no-cycle`。经 `shadcn 4.24.0` CLI 核查：

1. 当前 `src/components/ui/` 的 12 个文件均非官方 CLI 生成，且 `package.json` 仅安装了 `@radix-ui/react-slot`，其余交互原语均为手写 DOM 封装。
2. `src/common/` 中存在自研 `ThemeProvider.tsx`、0 引用的 `useRaceSafeRequest.ts`、手写 `useSubmitLock.ts` 以及死导出 `useHttpClient`，均已有生态官方标准实现（`next-themes`、TanStack Query `useQuery`/`useMutation`）。
3. 本项目使用显式数据流与静态可追踪抽象，继续严禁引入 `Proxy` 魔术拦截、全局隐式事件总线或不可静态追踪的字符串配置黑盒。

## Goals / Non-Goals

**Goals:**
- 将 `src/components/ui/` 全面切换为官方 `shadcn` CLI 管理的 Base UI（`@base-ui/react`，`style: "base-nova"`）组件体系，消除全部手写 UI 原语。
- 彻底移除 `src/common/` 中的冗余自研封装（自研 `ThemeProvider`、`useRaceSafeRequest`、`useSubmitLock`、死导出 `useHttpClient`），统一采用 `next-themes` 与 TanStack Query 原生 `useQuery`/`useMutation` 范式。
- 按 shadcn Dashboard 后台范式升级 `AdminLayout`（可折叠 `Sidebar` + `Breadcrumb` + `NavUser` `DropdownMenu`）、`UsersPage`（Base UI `Select` + 行操作 `DropdownMenu` + `Pagination` + `Sonner` Toast）、表单与弹窗（`Field` + `Controller` + `Dialog` / `AlertDialog`）以及 `StateViews`（基于 `Empty` / `Skeleton` / `Spinner` / `Button`）。
- 调整工程边界（ESLint `ui-hook` 白名单）、样式 Token（`tw-animate-css`、`shadcn/tailwind.css`、`--sidebar*`）与测试套件（jsdom polyfill + 交互测试），确保 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build` 全通过。

**Non-Goals:**
- 不修改后端接口路径、响应信封 `{ code, msg, data }`、`X-Request-Id`、分页参数或任何权限码。
- 不改变前端对称模块化注册机制（`src/modules/<mod>/index.ts` 对外导出面、`src/modules/index.ts` 装配入口与 `createModuleRegistry` 契约）。
- 不引入 TanStack Table 重度封装或服务端列配置黑盒，列表页保持显式受控表格列与静态可追踪的 JSX 渲染。
- 不修改 `openspec/config.yaml` 或 CI 工作流结构。

## Decisions

### Decision 1: 底层原语选用 Base UI（`style: "base-nova"`）并全量由 `shadcn` CLI 生成

- **选择**：将 `frontend/components.json` 切换为 `style: "base-nova"`、`iconLibrary: "lucide"`、`baseColor: "zinc"`，移除 `@radix-ui/react-slot`、`clsx`、`tailwind-merge`，安装单一原语包 `@base-ui/react` 与官方类名合并包 `cn`，开发依赖安装 `tw-animate-css` 与 `shadcn`；通过 `pnpm dlx shadcn@latest add ... --overwrite` 安装全部 UI 原语。
- **组件清单**：
  - 覆写替换（12 个）：`alert`、`badge`、`button`、`card`、`dialog`、`input`、`label`、`select`、`separator`、`skeleton`、`table`、`textarea`。
  - 新增引入（12 个 + 1 hook）：`alert-dialog`、`avatar`、`breadcrumb`、`dropdown-menu`、`empty`、`field`、`pagination`、`sheet`、`sidebar`、`sonner`、`spinner`、`tooltip`（`sidebar` 自动带入 `src/common/hooks/use-mobile.ts`）。
- **理由**：
  1. `@base-ui/react` 为单一树摇包，替代分散的十余个 `@radix-ui/react-*` 依赖，且与 React 19 + Tailwind CSS v4 深度适配。
  2. Base UI 原生采用 `render` prop（而非 `asChild` + `Slot`），与 `react-router` `<Link>` 组合更直观（如 `<SidebarMenuButton render={<Link to={item.path} />}>`）。
  3. Base UI 的 `AlertDialogAction` 默认渲染标准 `Button` 而非同步强制关闭，天然适配本项目异步高危确认弹窗失败留页回显错误的交互需求。
- **备选方案**：保留 Radix UI（`new-york`）。未选原因：依赖碎片化，且用户明确要求直接使用新版 Base UI 体系。
- **CLI 产物治理原则**：`src/components/ui/` 文件原则上保持 `shadcn` CLI 原样输出，不做业务魔改；仅在触发严格 `tsconfig`（如 `noUncheckedIndexedAccess` / `noUnusedLocals`）或 `eslint` 规则时做最小类型/导入修正，且严禁引入业务耦合。

### Decision 2: 主题系统全面切换为官方标准 `next-themes`

- **选择**：删除 `src/common/theme/ThemeProvider.tsx`，安装 `next-themes`（v0.4.6 原生声明支持 React 19）；在 `AppProviders.tsx` 最外层挂载 `<ThemeProvider attribute="class" defaultTheme={defaultTheme} enableSystem disableTransitionOnChange>`；`ui/sonner.tsx` 原样保留 shadcn CLI 官方产物（直接消费 `useTheme` from `next-themes`），不在 `ui/` 层做任何手工裁剪。
- **理由**：与 shadcn/ui 官方暗黑模式及 `Sonner` 文档 100% 对齐，内置 `light` / `dark` / `system` 三态切换、系统媒体查询同步与持久化，消除自研维护成本。
- **备选方案**：保留自研 `ThemeProvider` 并手改 `ui/sonner.tsx` 去掉 `next-themes`。未选原因：属于非标准分叉，违背“框架/生态已有不再自造封装”的目标。

### Decision 3: `src/common/` 精准瘦身与 ESLint 6 层边界适配

- **目录边界与删留清单**：
  - **删除**：
    - `src/common/theme/ThemeProvider.tsx`（由 `next-themes` 替代）
    - `src/common/hooks/useRaceSafeRequest.ts`（业务 0 引用死代码，由 TanStack Query `useQuery` 原生 `AbortSignal` 替代）
    - `src/common/hooks/useSubmitLock.ts`（由 TanStack Query `useMutation` + `mutationKey`/`queryClient.isMutating` 替代）
    - `src/common/utils/cn.ts`（官方 `base-nova` 组件已直接使用 `cn` 包，无需自封装 `clsx` + `tailwind-merge`）
    - `src/common/http/client.ts` 中的死导出 `useHttpClient`
  - **新增（CLI 托管）**：
    - `src/common/hooks/use-mobile.ts`（对应 `components.json` 的 `"hooks": "@/common/hooks"`，由 `shadcn add sidebar` 生成，并改用 React 19 `useSyncExternalStore` 满足 `react-hooks/set-state-in-effect` 规则）
  - **保留并重构**：
    - `src/common/components/StateViews.tsx`：保留 `LoadingView`、`EmptyView`、`ErrorView`、`ForbiddenView` 四个对外导出，内部剥离手写 `Card` 外壳，改用官方 `Empty`、`EmptyHeader`、`EmptyMedia`、`EmptyTitle`、`EmptyDescription`、`EmptyContent`、`Skeleton`、`Spinner`、`Button` 组合实现，继续承载 `Request ID` 展示与 403 缺失权限码展示。
  - **原样保留核心基座**：`src/common/http/`、`src/common/types/api.ts`、`src/common/auth/`、`src/common/module/`、`src/common/forms/applyValidationErrors.ts`。
- **ESLint 边界调整（`frontend/eslint.config.js`）**：
  - 保留 6 层架构模型（`ui`、`common`、`module`、`modules-root`、`app`、`styles`），移除已删除的 `cn-util` 分类，新增文件分类 `{ pattern: 'src/common/hooks/use-mobile.ts', category: 'ui-hook' }`；
  - `ui` 层允许列表为：`ui`、`ui-hook`（`src/common/hooks/use-mobile.ts`）以及外部 npm 包（`@base-ui/react`、`cn`、`lucide-react`、`sonner`、`class-variance-authority` 等）；继续严禁 `ui` 引用 `common/{auth,http,module,forms,components}` 与任何 `modules/*`。
- **备选方案**：将 `use-mobile.ts` 迁出 `src/common/` 到 `src/hooks/` 或保留本地 `cn.ts` 转发。未选原因：迁出 `src/common/` 会改变仓库顶层 4 目录结构（`app / common / components/ui / modules`），而保留 0 引用的 `cn.ts` 徒增 `clsx`/`tailwind-merge` 冗余封装；直接使用官方 `cn` 包并保留 `aliases.hooks = "@/common/hooks"` 是最精简且 CLI 零冲突的方案。

### Decision 4: 按 shadcn Dashboard 范式设计 `AdminLayout` 与模块挂载

- **模块导出与注册契约不变**：`src/modules/system/index.ts` 仍导出 `systemModule`（含 `publicRoutes`、`routes`、`menus`、`accountActions`、`permissions`），经 `src/modules/index.ts` 统一装配，`src/app/` 严禁直引具体业务模块。
- **布局结构**：
  - `AppProviders.tsx` 装配顺序：`next-themes` `ThemeProvider` -> `TooltipProvider`（满足 Base UI `Sidebar`/`Tooltip` 要求） -> `QueryClientProvider` -> `AuthProvider` -> `{children}` + `<Toaster />`。
  - `AdminLayout.tsx` 使用 `<SidebarProvider>` + `<Sidebar collapsible="icon">` + `<SidebarInset>`：
    - `SidebarHeader`：展示品牌标题 `bird-admin` 与版本 `Badge`。
    - `SidebarContent`：通过 `SidebarGroup` / `SidebarMenu` / `SidebarMenuItem` / `SidebarMenuButton`（`render={<Link to={...} />}`，`isActive` 跟随 `location.pathname`）渲染“控制台”及经 `registry.getAccessibleMenus(hasPermission)` 过滤后的模块菜单。
    - `SidebarFooter`：渲染 `NavUser` `DropdownMenu`（触发器含 `Avatar`、`AvatarFallback`、当前用户显示名与超管 `Badge`；菜单内依次渲染 `registry.accountActions` 声明项（如“修改密码”）、`DropdownMenuSeparator` 与“退出登录”）。
    - 顶栏 `<header>`：左侧为 `<SidebarTrigger />` + `<Separator orientation="vertical" />` + `<Breadcrumb>`（显式根据当前路由与已注册菜单匹配标题，无魔法字符串反射）；右侧为主题切换 `<DropdownMenu>`（浅色 / 深色 / 跟随系统，直接调用 `next-themes` `setTheme`）。

### Decision 5: 显式状态分层、Base UI 表单/弹窗适配与 `useMutation` 防重提交

- **状态分层**：
  - 服务端读状态：全部交由 TanStack Query `useQuery`（`queryKey` 绑定查询条件，`queryFn` 透传 `signal` 消除筛选/排序/翻页竞态）。
  - 服务端写状态：全部交由 TanStack Query `useMutation`（登录、创建管理员、编辑管理员、删除、重置密码、强制下线、修改当前密码）。
  - 本地 UI 状态：筛选输入框草稿、弹窗开关/当前编辑目标、表单输入状态（`react-hook-form`）与服务端查询参数显式分离。
- **弹窗防重与关闭阻断（替代 `useSubmitLock` 与手写 `Dialog.preventClose`）**：
  - **外层提升 `useMutation`**：在 `UserFormDialog`、`ResetPasswordDialog`、`ChangePasswordDialog`、`ConfirmActionDialog` 外层组件创建 `useMutation`（并指定稳定 `mutationKey`，如 `['system', 'users', 'create']`），确保即使父组件关闭并重开弹窗，在途 `mutation.isPending` 仍完整保留不丢锁。
  - **同步连点防重**：在提交触发入口同时检查 `mutation.isPending || queryClient.isMutating({ mutationKey }) > 0`（`queryClient.isMutating` 同步读取 `MutationCache`，杜绝同一事件循环内极快双击穿透 React 异步重渲染），并配合提交按钮 `disabled={isPending}`。
  - **Base UI `Dialog` / `AlertDialog` 关闭拦截**：
    - 受控 `open` + `onOpenChange={(nextOpen) => { if (!nextOpen && isPending) return; ... }}`；
    - 传 `disablePointerDismissal={isPending}` 拦截点击遮罩关闭；
    - `DialogContent` 传 `showCloseButton={!isPending}`（或在提交期间隐藏/禁用右上角关闭入口），无需魔改 `ui/dialog.tsx`；
    - `AlertDialog` 的取消按钮加 `disabled={isPending}`，确认按钮使用 `AlertDialogAction`（Base UI 中本身为标准 `Button`），提交成功后再调用 `onOpenChange(false)` 并触发 `toast.success(...)` 与 `queryClient.invalidateQueries`。
- **Base UI `Field` + `Select` 适配**：
  - 所有表单（`LoginPage`、`UserFormDialog`、`ResetPasswordDialog`、`ChangePasswordDialog`）改用官方 `FieldGroup`、`Field`（传 `data-invalid={Boolean(error)}`）、`FieldLabel`、`FieldError`；后端 422 明细仍通过 `applyApiValidationErrors(err, setError)` 精准回填到对应 `FieldError`。
  - 表单中的 `status` 下拉使用 `react-hook-form` `<Controller>` 绑定 Base UI `<Select>`；`UsersPage` 的 3 个筛选/排序下拉全部为受控 Base UI `<Select>`，且统一传入 `items`（`Record<string, string>` 或 `Array<{ label, value }>` 映射表），确保 `<SelectValue />` 始终呈现中文标签（如“全部状态”/“启用”/“按 ID 排序”）而非原始枚举值。
  - 筛选“全部状态”使用显式哨兵值 `'all'`（在查询构建处显式映射为 `''`），避免空串作为菜单项值引发语义歧义。
- **表格行操作与分页**：
  - `UsersPage` 行操作列按 shadcn 后台范式收拢至每行一个 `<DropdownMenu>`（触发按钮带 `aria-label={`操作 ${record.username}`}` 与 `MoreHorizontal` 图标）；每项操作通过 `PermissionGuard` 控制渲染；若当前用户对 `update` / `reset-password` / `kick` / `delete` 均无任何权限，则不渲染该行操作菜单按钮（或隐藏无意义空菜单），避免只读用户点击后弹出空列表。
  - 分页使用官方 `Pagination`（`PaginationContent`、`PaginationItem`、`PaginationPrevious`、`PaginationNext`、`PaginationLink`），显式处理首页/末页禁用态与中文标签（`text="上一页"` / `text="下一页"`）。

### Decision 6: 样式 Token 与 Vitest/jsdom 测试环境对齐

- **`src/styles/globals.css`**：引入 `@import "tw-animate-css";` 与 `@import "shadcn/tailwind.css";`，按 `base-nova`（`zinc`）标准定义 `:root` 与 `.dark` 全部变量（含 `--sidebar`、`--sidebar-foreground`、`--sidebar-primary`、`--sidebar-primary-foreground`、`--sidebar-accent`、`--sidebar-accent-foreground`、`--sidebar-border`、`--sidebar-ring`）及 `@theme inline` 映射。
- **`frontend/tests/setup.ts`**：集中补齐 jsdom 缺失的标准浏览器 API polyfill，避免各测试文件零散 mock：
  - `window.matchMedia`（`next-themes` 与 `use-mobile.ts` 必需）
  - `ResizeObserver`（Base UI 浮层定位/尺寸监听必需）
  - `Element.prototype.scrollIntoView`（Base UI 列表项键盘导航必需）
- **测试套件同步**：
  - `tests/theme.test.tsx`：改为验证 `next-themes` 集成（`light` / `dark` / `system` 切换、`document.documentElement.classList` 更新与持久化）。
  - `tests/http-and-hooks.test.tsx`：移除已删除的 `useRaceSafeRequest`/`useSubmitLock` 用例，保留 HTTP Client 契约测试并补充基于 TanStack Query `useQuery` 竞态取消与 `useMutation` 防重提交的标准范式验证。
  - `tests/eslint-boundaries.test.ts`：补充验证 `ui -> ui-hook`（`src/common/hooks/use-mobile.ts`）合法放行，而 `ui -> common/http` / `common/auth` / `modules` 仍被阻断。
  - `tests/auth-session-shell.test.tsx`、`tests/module-registry-shell.test.tsx`、`tests/system-module-pages.test.tsx`、`tests/auth-states-form.test.tsx`：同步适配 `Sidebar`、`NavUser` `DropdownMenu`、Base UI `Select`/`Dialog`/`AlertDialog`、行内操作 `DropdownMenu` 与 `Sonner` Toast 断言，保留全部核心安全/防重/竞态回归覆盖（含 W2/W3 场景）。

## Risks / Trade-offs

- **[Base UI + jsdom 浮层交互兼容性]** → Base UI 的 `Select`、`Menu`（`DropdownMenu`）与 `Dialog` 在 jsdom 中依赖 `matchMedia`、`ResizeObserver` 及指针/键盘事件，部分测试断言（如旧测试里 `getByTestId('dialog-backdrop')`）不再适用。**Mitigation**：在 `tests/setup.ts` 一次性补全标准 polyfill；W2/W3 回归测试改用真实用户交互（`user.keyboard('{Escape}')`、点击遮罩元素、验证关闭按钮隐藏/不可点、验证外层重开不丢 `useMutation` pending 锁）并在 `pnpm test` 中验证全绿。
- **[shadcn CLI 生成文件与严格 `tsconfig`/`eslint` 规则冲突]** → 本项目开启了 `noUncheckedIndexedAccess: true`、`noUnusedLocals: true` 与 `@typescript-eslint/no-explicit-any: error`，CLI 产物个别位置（如可选索引或未用导入）可能触发报错。**Mitigation**：安装后立即运行 `pnpm typecheck && pnpm lint`，仅做最小类型收窄修正，不改动组件公开 API 与样式约定。
- **[只读用户的表格行操作菜单空菜单风险]** → 将 5 个行操作按钮收拢进 `DropdownMenu` 后，若仅具备 `system:user:list` 的用户看到每行仍有 `...` 触发按钮且点开为空，会造成糟糕体验。**Mitigation**：渲染前基于 `hasPermission` 计算行操作可用性（或抽为轻量权限检查），无任何行写权限时不渲染操作触发按钮（与既有只读测试语义一致）。
- **[`next-themes` 在测试环境中的 localStorage 状态泄漏]** → `next-themes` 默认读写 `localStorage['theme']` 与 `document.documentElement.classList`。**Mitigation**：在测试 `beforeEach`/`afterEach` 清理 `localStorage` 与根元素 `light`/`dark` 类名，并在 `AppProviders` 透传可选 `defaultTheme` 供测试确定性初始化。

## Migration Plan

1. **依赖与配置初始化**：更新 `frontend/components.json` 至 `base-nova`，卸载 `@radix-ui/react-slot`，安装 `@base-ui/react`、`next-themes`、`sonner` 与开发依赖 `tw-animate-css`、`shadcn`，同步 `src/styles/globals.css` Token 与动画导入。
2. **CLI 生成标准 UI 原语与边界放行**：使用 `pnpm dlx shadcn@latest add ... --overwrite` 覆写 12 个旧组件并新增 12 个标准组件及 `use-mobile.ts`；更新 `frontend/eslint.config.js` 增加 `ui-hook` 白名单，立即验证 `pnpm typecheck` 与 `pnpm lint`。
3. **清理 `src/common/` 与重构基座**：删除 `ThemeProvider.tsx`、`useRaceSafeRequest.ts`、`useSubmitLock.ts` 及 `useHttpClient`，重构 `StateViews.tsx` 与 `AppProviders.tsx`。
4. **壳层与业务模块迁移**：按 shadcn Dashboard 范式重构 `AdminLayout.tsx`、`router.tsx`、`LoginPage.tsx`、`UsersPage.tsx` 及 4 个系统弹窗组件（接入 `useMutation`、`Field`、`Select`、`Dialog`、`AlertDialog`、`DropdownMenu`、`Pagination`、`Sonner`）。
5. **测试适配与全量门禁验收**：补全 `tests/setup.ts` polyfill，更新前端测试套件，执行 `openspec validate frontend-shadcn-base-ui-migration --strict`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build` 验证全通过。
6. **回滚策略**：本变更为纯前端改动且不涉及数据库或后端契约，若迁移途中出现异常可直接通过 Git 回退前端提交，零数据迁移回滚风险。
