# Tasks

## 1. 显式分组搜索契约与双层校验菜单搜索纯函数

- [x] 1.1 在 `frontend/src/common/search/` 新增 `types.ts`（显式同步分组契约 `GlobalSearchItem`/`GlobalSearchGroup`/`GlobalSearchProvider`）与 `menuSearch.ts`（`buildMenuSearchItems`、`filterMenuSearchItems`、`createMenuSearchProvider`）：严格同源侧边栏并执行「已注册前端路由 + 当前用户权限」双重校验（过滤未注册路由防 404、过滤前端路由无权项防 403、`menus: []` 仅保留「控制台」不回退、拒绝 `//` 与 `\`、路径去重），支持标题/目录/路径与多词不区分大小写交集匹配。
- [x] 1.2 编写纯函数单元测试，分别独立覆盖：标题搜索、祖先目录搜索（目录自身不成项、下属有权页面命中）、路径搜索（如 `users` 仅命中管理员页）、多词组合搜索、空输入保序、未注册路由过滤、动态菜单 `permission_code: null` 但前端路由需权限时的权限过滤、`menus: []` 不回退及非法路径过滤。

## 2. 居中命令搜索面板与顶栏集成

- [x] 2.1 在 `frontend/src/common/search/GlobalSearchDialog.tsx` 基于现有 `Dialog`、`Input`、`MenuIcon` 原语实现居中命令搜索面板：设置视口最大高度（`max-h-[min(75vh,560px)]`）固定输入区与提示栏并让结果列表独立滚动；支持 `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Esc` 全键盘导航，输入法组合态（`isComposing` / `keyCode === 229`）下跳过全部自定义方向键/起止键/回车拦截；渲染期安全派生有效高亮索引（菜单刷新/结果缩减自动夹紧不越界，空结果不设 `aria-activedescendant` 并渲染 `role="status"` 空态），选中前二次校验权限且仅当导航回调返回 `true` 时关闭面板。
- [x] 2.2 更新 `frontend/src/app/layouts/AdminLayout.tsx`：将 `handleNavigateGuarded(targetPath: string): boolean` 明确返回导航是否放行；在顶栏右上角（主题切换按钮左侧）新增紧凑搜索触发按钮（桌面显示「搜索菜单...」与平台自适应 `Ctrl K`/`⌘K` 徽章，窄屏收缩为图标）；挂载全局 `Ctrl+K`/`⌘+K` 快捷键监听（仅在无其他实际打开态 `[role="dialog"]`/`[role="alertdialog"]` 且非 `isComposing`/修饰键冲突时唤出，忽略残留隐藏/已关闭节点，面板打开时再按直接关闭）；菜单/权限变化实时重建搜索源，认证 `sessionEpoch` 变更时自动关闭并清空草稿。

## 3. 自动化测试、真实浏览器验收与质量门禁

- [x] 3.1 新增前端集成测试 `frontend/tests/global-menu-search.test.tsx`，覆盖：顶栏按钮与 `Ctrl+K`/`⌘+K` 唤出/关闭及关闭后焦点恢复、公开页 `/login` 与实际打开态业务弹窗防叠加（且残留已关闭节点不阻塞）、输入法组合态下方向键/`Home`/`End`/`Enter` 均不误触发、标题/目录/路径/多词匹配与无权/未注册/`menus: []` 过滤、菜单动态改名/权限撤销后的实时候选与高亮协调、大量菜单结果滚动容器结构、无结果 `role="status"` 与空 `aria-activedescendant`、全键盘跳转同步多标签与纯标题，以及提交锁拦截（返回 `false` 不关闭假装跳转）。
- [x] 3.2 执行全量前端质量门禁：`pnpm typecheck`、`pnpm lint`（0 错 0 警）、`pnpm test`、隔离目录生产构建（`output.cleanDistPath = false` 输出至 `temp/` 唯一目录避免删除既有 `dist/`）、`openspec validate frontend-global-menu-search --strict`、`openspec validate --all --strict` 与 `git diff --check`。
- [ ] 3.3 完成真实浏览器环境验收（验证桌面/窄屏顶栏表现、`Ctrl+K`/`⌘+K` 拦截浏览器默认快捷键、真实中文输入法组合态选词不误跳、关闭后焦点归位与大量菜单结果区独立滚动）并记录结果（注：桌面/窄屏顶栏、原生 `Ctrl+K`/`Esc`、焦点恢复、隐藏父容器残留弹窗防误阻断与大量结果独立滚动已在真实 Chrome 实测通过；尚待本机人工调起真实 OS 中文输入法选词确认后勾选）。
