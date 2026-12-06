# Tasks

## 1. shadcn/ui（Base UI）基础设施、依赖与边界对齐

- [x] 1.1 更新 `frontend/components.json` 至 Base UI 官方风格（`style: "base-nova"`、`iconLibrary: "lucide"`、`baseColor: "zinc"`，保持既有 `aliases`），调整 `frontend/package.json` 依赖（卸载 `@radix-ui/react-slot`、`clsx`、`tailwind-merge`，安装 `@base-ui/react`、`cn`、`next-themes`、`sonner` 与开发依赖 `tw-animate-css`、`shadcn`），执行 `pnpm install` 并通过 `pnpm dlx shadcn@latest info` 验证识别为 `base-nova` / `base` 配置。
- [x] 1.2 通过官方 CLI（`pnpm dlx shadcn@latest add ... --overwrite`）覆写替换 `frontend/src/components/ui/` 下全部现有 12 个手写组件（`alert`、`badge`、`button`、`card`、`dialog`、`input`、`label`、`select`、`separator`、`skeleton`、`table`、`textarea`）并新增标准后台组件（`alert-dialog`、`avatar`、`breadcrumb`、`dropdown-menu`、`empty`、`field`、`pagination`、`sheet`、`sidebar`、`sonner`、`spinner`、`tooltip` 及配套 `src/common/hooks/use-mobile.ts`），验证 `src/components/ui/` 中不再残留 `@radix-ui/*` 导入且仅包含官方标准原语。
- [x] 1.3 更新 `frontend/src/styles/globals.css` 引入 `@import "tw-animate-css";` 与 `@import "shadcn/tailwind.css";`，补齐 `base-nova`（`zinc`）完整明暗语义 Token 及 `--sidebar*` 变量，确认 `pnpm build` 样式编译无告警。
- [x] 1.4 调整 `frontend/eslint.config.js` 的 `boundaries/files` 与 `boundaries/dependencies` 规则，新增 `ui-hook` 分类白名单放行 `src/common/hooks/use-mobile.ts`（同时保持 `ui` 严禁引用 `common/{auth,http,module}` 与 `modules/*`），在 `frontend/tests/setup.ts` 补齐 jsdom 所需的 `window.matchMedia`、`ResizeObserver`、`Element.prototype.scrollIntoView` polyfill，并更新运行 `pnpm test tests/eslint-boundaries.test.ts` 验证边界白名单与禁令均通过。

## 2. 清理 `src/common/` 非标准自研封装与重构共享视图

- [x] 2.1 移除非标准自研文件（按安全规范迁移至 `temp/` 隔离目录）：`frontend/src/common/theme/ThemeProvider.tsx`、`frontend/src/common/hooks/useRaceSafeRequest.ts`、`frontend/src/common/hooks/useSubmitLock.ts`、`frontend/src/common/utils/cn.ts`，移除 `frontend/eslint.config.js` 中无用的 `cn-util` 分类以及 `frontend/src/common/http/client.ts` 中未使用的 `useHttpClient` 导出，确认全仓 `grep` 不再残留任何对已移除模块的导入。
- [x] 2.2 更新 `frontend/src/app/providers/AppProviders.tsx` 使用官方 `next-themes` `ThemeProvider`（`attribute="class"`、`enableSystem`、`disableTransitionOnChange`）、`TooltipProvider`、`QueryClientProvider`、`AuthProvider` 与官方 `<Toaster />`（`ui/sonner`），并同步更新运行 `pnpm test tests/theme.test.tsx` 验证浅色/深色/跟随系统切换及持久化。
- [x] 2.3 重构 `frontend/src/common/components/StateViews.tsx`，保留 `LoadingView`、`EmptyView`、`ErrorView`、`ForbiddenView` 公开契约并全部改用官方 `Empty`、`Skeleton`、`Spinner`、`Button` 原语组合，同步更新运行 `pnpm test tests/auth-states-form.test.tsx` 与 `pnpm test tests/http-and-hooks.test.tsx`（以 TanStack Query `useQuery` 竞态取消与 `useMutation` 防重提交验证替代已删除的旧 Hook 测试）。

## 3. 按 shadcn Dashboard 范式重构后台壳层

- [x] 3.1 重构 `frontend/src/app/layouts/AdminLayout.tsx` 与 `frontend/src/app/router.tsx`，采用 `SidebarProvider` + 可折叠 `Sidebar`（`SidebarHeader`、`SidebarContent` 动态权限导航、`SidebarFooter` 的 `NavUser` `DropdownMenu` 承载 `registry.accountActions` 与退出登录）+ `SidebarInset` + 顶栏 `SidebarTrigger`/`Separator`/`Breadcrumb`/主题切换 `DropdownMenu`（消费 `next-themes`），保持 `src/app/` 不直引具体业务模块。
- [x] 3.2 更新并运行 `pnpm test tests/module-registry-shell.test.tsx` 与 `pnpm test tests/auth-session-shell.test.tsx`，验证动态权限侧边栏过滤、403 无权限拦截、会话恢复/5xx 重试/401 回跳、以及通过账号 `DropdownMenu` 触发 `accountActions` 弹窗与退出登录全部通过。

## 4. 按 shadcn/ui（Base UI）标准范式重构 `system` 模块页面与弹窗

- [x] 4.1 重构 `frontend/src/modules/system/pages/LoginPage.tsx` 与 `frontend/src/modules/system/components/ChangePasswordDialog.tsx`，采用官方 `FieldGroup`/`Field`/`FieldLabel`/`FieldError`、`Alert`/`AlertDescription`、`Dialog` 与 TanStack Query `useMutation`（结合 `queryClient.isMutating` 与 `Dialog` 受控关闭拦截替代 `useSubmitLock`），修改密码成功后触发 `Sonner` Toast 提示并清理会话回跳登录页；运行针对登录与改密路径的 `pnpm test tests/system-module-pages.test.tsx` 验证表单校验、401/422/429/503 错误提示与防重提交通过。
- [x] 4.2 重构 `frontend/src/modules/system/components/UserFormDialog.tsx`、`frontend/src/modules/system/components/ResetPasswordDialog.tsx` 与 `frontend/src/modules/system/components/ConfirmActionDialog.tsx`：`UserFormDialog` 使用 `Field` + `react-hook-form` `Controller` 绑定 Base UI `Select`（含明确中文 label 映射）；`ConfirmActionDialog` 底层切换为标准 Base UI `AlertDialog`；所有弹窗在外层持有带稳定 `mutationKey` 的 `useMutation` 并在提交期间阻断 ESC、遮罩与关闭按钮关闭（且外部强制关闭重开不丢 pending 锁），操作成功后展示 `Sonner` Toast 并刷新列表。
- [x] 4.3 重构 `frontend/src/modules/system/pages/UsersPage.tsx`：3 组筛选/排序控件改用带中文 `items` 映射的 Base UI `Select`（“全部状态”采用显式哨兵值映射为 `''`），行操作按 shadcn 后台范式收拢至每行 `DropdownMenu`（逐项包裹 `PermissionGuard`，无任何行写权限时不渲染操作触发器），分页改用官方 `Pagination`，空态/加载态/错误态继续复用重构后的 `StateViews`；同步更新并运行 `pnpm test tests/system-module-pages.test.tsx` 验证全部列表状态、权限显隐、竞态取消、创建 `null` 语义、422/403/409/503 映射与 W2/W3 弹窗防重回归测试全通过。

## 5. 全量范围门禁验收

- [x] 5.1 在仓库根目录执行 `openspec validate frontend-shadcn-base-ui-migration --strict`，确认 OpenSpec 提案、增量规范、设计与任务校验 0 错误 0 警告。
- [x] 5.2 在 `frontend/` 目录依次执行 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`，确认全部静态类型检查、6 层模块边界与防环校验、全部单元测试/交互回归测试及生产构建均零错误通过，并核对无残留 `@radix-ui/*` 依赖或未使用的自封装 UI/Hook 文件。

## Workflow follow-up

- 完成任务实施与代码审查后归档该变更（`openspec archive`）并同步主规范。
