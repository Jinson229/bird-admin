# Tasks

## 1. 前端公共基座：全站框内一键清除与标准表格/分页组件

- [x] 1.1 在 `frontend/src/components/ui/select.tsx` 的 `SelectPrimitive.Icon` 渲染图标上补充 `data-slot="select-icon"` 属性（保持 `ui/select.tsx`、`ui/input.tsx`、`ui/textarea.tsx` 原语层零业务逻辑与零文案硬编码）。
- [x] 1.2 新增 `frontend/src/common/components/ClearableInput.tsx`：封装 `@/components/ui/input`，参照 Ant Design `Input`/`Input.Password` 实现默认开启（`allowClear = true`）的框内右侧一键清除（有值含空格且未禁用/只读时常显 `×`、预留右侧内边距防遮挡、总宽度恒定、屏蔽 `type="search"` 原生清除图标、`onMouseDown` 防失焦校验闪烁、原生 setter + 冒泡 `input` 事件同时兼容受控与 RHF `register()`、清除后清空为 `''` 并回焦 `<input>` 且不提交表单）。
- [x] 1.3 新增 `frontend/src/common/components/ClearableTextarea.tsx`：封装 `@/components/ui/textarea`，参照 Ant Design `Input.TextArea` 实现框内右上角定位的一键清除按钮与右侧留白，兼容受控与 RHF 表单，清除后同步清空为 `''`、回焦 `<textarea>` 且不提交表单。
- [x] 1.4 重构 `frontend/src/common/components/ClearableSelect.tsx`：参照 Ant Design `Select` 采用 `group/clearable-select` `relative` 容器 + 框内右侧绝对定位独立兄弟 `<button>`（杜绝按钮嵌套、总宽度恒定无抖动），有值且未禁用时常态展示下拉箭头、悬停或键盘聚焦原地切换为 `×`（触屏 `@media (hover: none)` 直接展示 `×`），点击/键盘触发清除仅清空值并回焦至下拉触发器且不展开下拉或提交表单。
- [x] 1.5 优化 `frontend/src/common/components/DateRangeFilter.tsx`：参照 Ant Design `RangePicker` 将外置清除按钮改为框内右侧绝对定位独立兄弟 `<button>`，有单/双边值或坏输入草稿且未禁用时常显 `×` 并为触发按钮增加右侧留白（`pr-8`）防文字重叠，保持点击清空不展开日历弹窗、不自动查询且焦点归位至触发按钮。
- [x] 1.6 新增 `frontend/src/common/components/DataTablePagination.tsx`：封装 `@/components/ui/pagination` 与 `@/components/ui/select`，实现简体中文文案（「共 N 条，第 X / Y 页」「每页」「条」「上一页」「下一页」）、首尾页与省略号页码窗口纯函数、`10 / 20 / 50 / 100` 每页条数切换及首尾页/禁用态保护。
- [x] 1.7 新增 `frontend/src/common/components/DataTableCard.tsx`：统一 `Card` + `CardContent(className="space-y-4")` 16px 上下内边距、工具栏与可选校验提示槽、加载/错误/空态分发、统一 `rounded-lg border` 表格容器与固定标准密度样式（表头轻底色 `bg-muted/40` 与统一表头/单元格内边距）。

## 2. 业务模块页面与表单统一接入（system 与 ops）

- [x] 2.1 改造 `frontend/src/modules/system/pages/UsersPage.tsx` 与 `frontend/src/modules/system/pages/RolesPage.tsx`：接入 `DataTableCard`、`DataTablePagination` 与筛选栏 `ClearableInput`，移除局部 `buildVisiblePages` 与手写分页，支持 `page_size` 切换（切条数重置 `page = 1`、查询保留 `page_size`、重置恢复 `20`、多标签自动保留），并统一空值占位为 `—`。
- [x] 2.2 改造 `frontend/src/modules/system/pages/DeptsPage.tsx` 与 `frontend/src/modules/system/pages/MenusPage.tsx`：接入 `DataTableCard`（树表不传分页）与筛选栏 `ClearableInput`，统一刷新按钮请求中 `disabled={isFetching}`、表格外框 `rounded-lg border`，并将禁用态 `Badge` 统一为 `destructive` 红色。
- [x] 2.3 改造 `frontend/src/modules/ops/pages/LoginLogsPage.tsx` 与 `frontend/src/modules/ops/pages/OperationLogsPage.tsx`：接入 `DataTableCard`、`DataTablePagination` 与筛选栏 `ClearableInput`（消除多余 `pt-6` 与英文 `Previous` / `Next`，支持 `page_size` 切换且查询保留当前 `page_size`、重置恢复默认 `20`），删去页面局部 `formatDateTime` 改用 `@/common/utils/dateTime`，统一查询按钮带搜索图标、用户名输入改为标准 `ClearableInput`（移除重复的 `InputGroup` 放大镜前缀）、刷新按钮请求中禁用、空值占位统一为 `—`，并在缺少 `view` 权限时隐藏整列「操作」列。
- [x] 2.4 改造 `frontend/src/modules/system/pages/ProfilePage.tsx`：修正左侧账号概览卡片 `CardContent` 多余的 `pt-6`；基础资料与修改密码卡片的输入框/文本域统一接入 `ClearableInput` 与 `ClearableTextarea`（通过 RHF `Controller` 保证「重置」按钮与自我简介 `N / 255` 字数统计和脏状态实时同步，且清空邮箱/手机号保存继续按 `null` 提交）。
- [x] 2.5 改造其余业务表单与选择器：`LoginPage.tsx`、`UserFormDialog.tsx`、`RoleFormDialog.tsx`、`DeptFormDialog.tsx`、`MenuFormDialog.tsx`（含 `route_path` 用 `Controller` 与快捷路由预设回填保持同步）、`ResetPasswordDialog.tsx` 及 `TreeCheckboxPicker.tsx` 顶部搜索框统一接入 `ClearableInput` / `ClearableTextarea`；确保排序号 `type="number"`、编辑态禁用/只读编码或用户名、必选下拉框及提交锁定态均不提供清除入口。

## 3. ESLint 防漂移门禁与自动化测试

- [x] 3.1 在 `frontend/eslint.config.js` 中为 `src/modules/**/*.{ts,tsx}` 新增 `no-restricted-imports` 规则，禁止业务模块直接导入 `@/components/ui/pagination`（指引统一使用 `@/common/components/DataTablePagination`）。
- [x] 3.2 在 `frontend/tests/eslint-boundaries.test.ts` 中补充架构门禁测试，验证业务模块直引 `ui/pagination` 触发 ESLint 报错、而 `src/common/` 封装与业务模块引用 `DataTablePagination` 放行。
- [x] 3.3 新增 `frontend/tests/data-table-components.test.tsx`，覆盖 `DataTablePagination` 省略号页码窗口纯函数、简体中文文案、首尾页禁用、每页条数 `10/20/50/100` 切换重置页码与 `DataTableCard` 加载/错误/空/数据态渲染及无多余 `pt-6` 断言。
- [x] 3.4 新增 `frontend/tests/clearable-form-inputs.test.tsx` 并更新 `frontend/tests/clearable-select-and-date-range.test.tsx`：
  - 验证 `ClearableInput`（含 `text`/`email`/`tel`/`search`/`password`、受控与 RHF `register()` / `Controller`、空格值、`disabled`/`readOnly`/`allowClear={false}`、`onMouseDown` 防先失焦、清除后回焦且不提交表单）与 `ClearableTextarea`（右上角定位、多行清空与字数联动）；
  - 验证 `ClearableSelect` 框内绝对定位独立兄弟按钮（无 `<button>` 嵌套）、常态箭头 + 悬停/聚焦替换 `×` + 触屏兜底策略、点击/键盘清除后回焦触发器且不展开下拉或提交表单；
  - 验证 `DateRangeFilter` 框内右侧独立兄弟按钮、有值右侧留白防重叠、清空草稿不展开弹窗且不自动查询。
- [x] 3.5 更新 `frontend/tests/ops-module-pages.test.tsx`、`frontend/tests/system-module-pages.test.tsx`、`frontend/tests/system-roles-datascope.test.tsx`、`frontend/tests/system-dept-menu-pages.test.tsx`、`frontend/tests/navigation-filter-experience.test.tsx` 与个人中心/表单相关测试，验证日志页中文分页与无 `view` 权限隐藏整列操作列、`page_size` 切换竞态与查询保留/重置恢复/多标签保存恢复、筛选文本一键清除仅改草稿不自动查询、表单必填校验/编程式 `reset()`/`setValue()` 同步、时间格式与 `—` 空值以及全站禁用态红 Badge 统一。

## 4. 门禁验收

- [x] 4.1 执行 OpenSpec 严格校验：`openspec validate unify-data-table-and-inline-clear --strict`。
- [x] 4.2 执行前端全量门禁：`cd frontend && pnpm typecheck && pnpm lint && pnpm test && pnpm build`，确认零报错且全部测试通过。
