# Proposal

## Why

当前前端 `frontend/src/components/ui/` 下的 12 个组件大多是仿照 shadcn/ui 风格自行手写封装的轻量版本（仅 `Button` 使用了 `@radix-ui/react-slot`，`Dialog`、`Select`、`Label`、`Separator` 等均为手写 DOM/原生元素封装），同时页面与 `src/common/` 中也存在自研 `ThemeProvider`、未使用的 `useRaceSafeRequest`、手写 `useSubmitLock` 以及手写侧边栏/分页/表单错误块等重复造轮子实现。随着后续业务模块增加，持续维护自封装原语和自造交互逻辑成本高且缺少完整无障碍、焦点管理与现代后台交互范式；应当趁业务模块尚处于初期阶段，将前端 UI 与公共交互全面切换为官方 `shadcn/ui`（基于新 Base UI `@base-ui/react`）及 React 生态标准范式。

## What Changes

- **切换为官方 `shadcn/ui` + Base UI 组件体系（BREAKING）**：
  - 将 `frontend/components.json` 切换为 `style: "base-nova"`、`iconLibrary: "lucide"`、`baseColor: "zinc"`，卸载 `@radix-ui/react-slot`、`clsx`、`tailwind-merge`，引入 `@base-ui/react`、`cn`、`next-themes`、`sonner` 及 Tailwind v4 动画/样式开发依赖（`tw-animate-css`、`shadcn`）。
  - 通过官方 `shadcn` CLI 覆写替换 `src/components/ui/` 下全部现有 12 个手写组件（`alert`、`badge`、`button`、`card`、`dialog`、`input`、`label`、`select`、`separator`、`skeleton`、`table`、`textarea`），移除手写 `Dialog` 的自定义 `preventClose` 等非标准原语接口。
  - 通过官方 `shadcn` CLI 新增后台所需标准组件：`alert-dialog`、`avatar`、`breadcrumb`、`dropdown-menu`、`empty`、`field`、`pagination`、`sheet`、`sidebar`、`sonner`、`spinner`、`tooltip`（及配套 `use-mobile` hook）。
  - 更新 `src/styles/globals.css` 引入 `tw-animate-css`、`shadcn/tailwind.css` 并补齐 `--sidebar*` 明暗语义化 CSS Token。
- **剔除 `frontend/src/common/` 中不符合标准范式的自研封装（BREAKING）**：
  - 移除自研 `src/common/theme/ThemeProvider.tsx`，全面改用官方标准 `next-themes`（支持 `light` / `dark` / `system`，并与官方 `ui/sonner.tsx` 原生对接）。
  - 移除业务代码 0 引用的 `src/common/hooks/useRaceSafeRequest.ts`，统一使用 TanStack Query `useQuery` 原生 `AbortSignal` 与 `queryKey` 处理请求竞态。
  - 移除自研 `src/common/hooks/useSubmitLock.ts`，写操作提交与防重锁定统一改用 TanStack Query `useMutation`（结合外层挂载与原生 `isPending` / `queryClient.isMutating`）。
  - 移除自研 `src/common/utils/cn.ts`（官方 `base-nova` 组件已直接使用 `cn` 包，不再需要自封装 `clsx` + `tailwind-merge`）。
  - 移除 `src/common/http/client.ts` 中未使用的空壳导出 `useHttpClient`。
  - 保留 `src/common/components/StateViews.tsx` 供壳层与业务模块复用，但内部改用官方 `Empty`、`Skeleton`、`Spinner`、`Button` 原语实现。
  - 保留后端契约与模块化架构基座（`common/http/`、`common/types/api.ts`、`common/auth/`、`common/module/`、`common/forms/applyValidationErrors.ts`）。
- **按 shadcn/ui Dashboard 范式重构后台壳层与 `system` 模块页面**：
  - `AppProviders.tsx` 装配 `next-themes` `ThemeProvider` -> `TooltipProvider` -> `QueryClientProvider` -> `AuthProvider` 与全局 `<Toaster />`。
  - `AdminLayout.tsx` 改用 `SidebarProvider` + 可折叠 `Sidebar` + `SidebarInset` + 顶栏 `SidebarTrigger`/`Breadcrumb`/主题切换 `DropdownMenu`；账号信息与经模块注册表注入的 `accountActions`（如修改密码）、退出登录按 shadcn 后台范式收拢在 `SidebarFooter` 的 `NavUser` `DropdownMenu` 中。
  - `LoginPage.tsx`、`UserFormDialog.tsx`、`ChangePasswordDialog.tsx`、`ResetPasswordDialog.tsx` 统一采用 Base UI `Field`（`FieldGroup`、`Field`、`FieldLabel`、`FieldError`）+ `react-hook-form`（`Controller` 适配受控 Base UI `Select`）+ `Alert`/`AlertDescription` + 标准 `Dialog` 受控关闭守卫。
  - `ConfirmActionDialog.tsx` 底层改用标准 `AlertDialog`。
  - `UsersPage.tsx` 筛选排序改用 Base UI `Select`，行内操作按钮按 shadcn 后台范式收拢到每行 `DropdownMenu`（仍逐项受 `PermissionGuard` 权限码控制），分页改用 `Pagination`，写操作成功通过 `Sonner` Toast 提供反馈。
- **工程边界与测试体系对齐标准 shadcn/ui**：
  - 更新 `frontend/eslint.config.js` 的 6 层依赖边界：在保持严禁 `ui` 耦合业务逻辑与 `common/{auth,http,module}` 的前提下，为 shadcn CLI 生成的 `src/common/hooks/use-mobile.ts` 增加 `ui-hook` 白名单。
  - 在 `frontend/tests/setup.ts` 补齐 jsdom 所需的 `window.matchMedia`、`ResizeObserver`、`scrollIntoView` 等 polyfill，并同步更新主题、边界、壳层与 `system` 模块测试套件。

## Capabilities

### New Capabilities

（无新增顶层业务能力域。）

### Modified Capabilities

- `frontend/admin-shell`: 升级基础原语层为官方 `shadcn/ui`（Base UI）CLI 管理体系，主题系统切换为 `next-themes`（支持明暗与跟随系统），后台壳层升级为可折叠 `Sidebar` + `Breadcrumb` + `NavUser` `DropdownMenu`（承载 `accountActions` 与退出登录）与全局 `Sonner` Toast，请求竞态与防重复提交收敛为 TanStack Query 原生 `useQuery`/`useMutation` 范式，并保留基于官方原语重构的公共状态视图。
- `system/user-management`: 更新前端登录页与管理员管理交互规范——表单使用 shadcn Base UI `Field` 与受控 `Select`，高危操作确认改用 `AlertDialog`，列表行操作收拢至按权限码过滤的 `DropdownMenu` 并使用 `Pagination` 分页与 `Sonner` 成功反馈，全部写操作通过 `useMutation` 保持防重锁定与提交期间弹窗关闭拦截。

## Impact

- **受影响的前端模块与边界**：
  - `frontend/src/components/ui/`：全量替换为官方 `shadcn/ui`（Base UI `base-nova`）组件，无新增跨模块依赖。
  - `frontend/src/common/`：删除 `theme/ThemeProvider.tsx`、`hooks/useRaceSafeRequest.ts`、`hooks/useSubmitLock.ts`、`utils/cn.ts` 及 `http/client.ts` 中的 `useHttpClient`；新增由 shadcn CLI 生成的 `hooks/use-mobile.ts`；重构 `components/StateViews.tsx`；不改变 `common/module/`、`common/auth/`、`common/http/`、`common/types/api.ts` 对外契约与模块注册机制。
  - `frontend/src/app/`：重构 `providers/AppProviders.tsx`、`layouts/AdminLayout.tsx`、`router.tsx`；继续遵守 `app` 仅经 `src/modules/index.ts` 装配模块的边界，不直引具体业务模块。
  - `frontend/src/modules/system/`：重构 `pages/LoginPage.tsx`、`pages/UsersPage.tsx`、`components/{UserFormDialog,ResetPasswordDialog,ChangePasswordDialog,ConfirmActionDialog}.tsx`；不改变 `system` 模块对外 `index.ts` 导出面、路由路径与权限码。
  - 工程与测试文件：`frontend/components.json`、`frontend/package.json`、`frontend/pnpm-lock.yaml`、`frontend/src/styles/globals.css`、`frontend/eslint.config.js`、`frontend/tests/{setup.ts,theme.test.tsx,http-and-hooks.test.tsx,eslint-boundaries.test.ts,module-registry-shell.test.tsx,auth-session-shell.test.tsx,system-module-pages.test.tsx,auth-states-form.test.tsx}`。
- **后端、数据库与共享契约影响**：
  - **无后端变更**：不涉及任何 `backend/` 模块、模块间 `requires` 依赖、对外 `api/` 门面、`event/` 契约、Phinx 数据库迁移、HTTP 响应/分页契约、权限码定义或路由鉴权变更。
