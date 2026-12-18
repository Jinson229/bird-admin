# Proposal

## Why

当前前端管理后台的 6 个表格列表页（`system` 模块 4 个、`ops` 模块 2 个）各自直接拼接 `shadcn/ui` 原语，导致页面风格显著漂移：运维日志页在已自带 `py-(--card-spacing)` 的 `Card` 内额外叠加 `pt-6` 造成上边距多出 24px；日志页漏传分页中文文案退化为原语默认英文 `Previous` / `Next` 且仅显示单页码；各页写死 `page_size = 20` 无法调整每页条数；时间格式、空值占位、禁用态 Badge 颜色、查询/刷新按钮与操作列显隐各不一致。同时，全站表单组件的一键清除体验极不统一：现有 `ClearableSelect` 与 `DateRangeFilter` 的清除按钮置于输入框外部，既显突兀又在有/无值切换时导致工具栏宽度抖动；而全站列表筛选框、弹窗表单与个人中心里的单行文本、密码、搜索输入框及多行文本域普遍缺乏框内一键清除能力。

本变更暂不引入多语言（保持全站统一简体中文），通过下沉前端公共表格骨架与分页组件、参照 Ant Design 表单组件 `allowClear` 逻辑建立全站统一的框内一键清除体系，并补充 ESLint 架构门禁，从结构上根治当前视觉/交互割裂并防止后续新模块再次漂移。

## What Changes

- **前端 `common` 基座新增统一表格骨架与分页组件**：
  - 新增 `DataTableCard`：统一所有分页列表页与树形表格页的外层 `Card` / `CardContent` 16px 上下内边距、筛选与操作工具栏槽、可选校验告警槽、加载/错误/空态分发以及标准圆角边框表格容器（`rounded-lg border`）。
  - 新增 `DataTablePagination`：封装 `@/components/ui/pagination` 原语（保持 `src/components/ui/` 纯净不被魔改），统一简体中文文案（「上一页」「下一页」「共 N 条，第 X / Y 页」）、首尾页与省略号页码窗口、禁用态及响应式布局，并新增每页条数 `page_size` 切换器（`10 / 20 / 50 / 100`，默认 `20`）。
- **参照 Ant Design `allowClear` 逻辑统一全站表单组件框内一键清除体系**：
  - 新增 `ClearableInput`（封装 `@/components/ui/input`，保持原语层纯净）：为单行文本、邮箱、电话、搜索、密码输入框提供默认开启的框内右侧一键清除能力（`allowClear`，默认 `true`）；有内容（含空格）且未禁用/只读时在框内右侧常显 `×`，预留右侧内边距防文字遮挡且总宽度恒定；`onMouseDown` 阻止先失焦防校验闪烁，点击/键盘清除后清空值并回焦 `<input>` 且不提交表单；`type="search"` 隐藏浏览器原生清除按钮防双 `×`；兼容受控模式与 `react-hook-form`。
  - 新增 `ClearableTextarea`（封装 `@/components/ui/textarea`）：参照 Ant Design `Input.TextArea` 在框内右上角定位一键清除按钮，预留右侧内边距避免首行文本被遮挡，清空后同步更新表单值与字数统计并回焦 `<textarea>`。
  - 重构 `ClearableSelect`：改用 `relative` 容器 + 框内右侧绝对定位独立兄弟 `<button>`（合法 DOM 无按钮嵌套、总宽度恒定零抖动），参照 Ant Design `Select` 复用原下拉箭头槽位——有选中值且未禁用时常态保持下拉箭头，鼠标悬停或键盘聚焦时平滑切换为 `×`（无 hover 触屏设备直接显示 `×`），点击框内其余区域照常展开下拉，点击 `×` 清除并回焦触发器。
  - 同步优化 `DateRangeFilter`：参照 Ant Design `RangePicker`，将触发按钮外部的独立清除按钮改为框内右侧绝对定位独立兄弟 `<button>`，有任意单/双边日期时间或坏输入草稿且未禁用时在右侧展示 `×` 并预留触发器右侧内边距防文字遮挡，消除外部孤立按钮与宽度抖动。
  - 明确非清除边界：排序号数字框（`type="number"`）、日期弹窗内时间微调框（`type="time"`）、必选/禁改下拉框、复选框、开关及禁用/只读/提交锁定态控件不提供框内清除入口；全站 6 个列表/树表筛选栏、登录页、个人中心、用户/角色/部门/菜单/重置密码弹窗表单以及 `TreeCheckboxPicker` 关键词搜索框统一接入上述清除组件。
- **统一全站表格视觉规范、标准密度与列操作约定**：
  - 全部 6 个列表/树表页（`UsersPage`、`RolesPage`、`DeptsPage`、`MenusPage`、`LoginLogsPage`、`OperationLogsPage`）接入 `DataTableCard`；4 个分页页接入 `DataTablePagination` 与 `page_size` 状态联动（切条数重置 `page = 1`、查询保留当前 `page_size`、重置恢复默认 `20`、标签切换自动保留）。
  - 统一固定标准表格密度（表头轻底色 `bg-muted/40`、统一单元格间距、等宽数字 `font-mono text-xs tabular-nums`）、时间格式全站统一走 `@/common/utils/dateTime`（移除 `ops` 局部 `toLocaleString`）、空值占位全站统一为 `—`、状态 Badge「禁用」全站统一为 `destructive` 红色。
  - 统一工具栏（查询按钮统一带搜索图标、刷新按钮请求中禁用防连点）与行操作列规范（最右对齐、无可用行权限时整列隐藏、单轻操作直出幽灵按钮、多操作收敛进 `DropdownMenu` 并将危险操作置底分隔）。
  - 顺手修正 `ProfilePage` 左侧账号概览卡片 `CardContent` 多余的 `pt-6`，使其与右侧三张卡片顶部内边距对齐。
- **新增 ESLint 防漂移门禁**：
  - 在 `frontend/eslint.config.js` 中限制 `src/modules/*` 直接导入 `@/components/ui/pagination`，强制所有业务模块统一通过 `src/common/components/DataTablePagination` 消费分页能力。

## Capabilities

### New Capabilities

（无新增顶层能力；均沉淀于既有前端基座与运维审计日志规格内）

### Modified Capabilities

- `frontend/admin-shell`: 新增「管理后台标准数据表格、分页条数切换与工具栏/列操作规范」要求与「表单输入组件框内一键清除规范」要求（覆盖文本/邮箱/电话/搜索/密码输入框框内右侧一键清除、多行文本域框内右上角一键清除、与受控/RHF 表单联动及非清除控件边界）；修改「业务可选下拉框的一键清除」要求，将外置清除按钮升级为框内右侧嵌入式（参照 Ant Design `Select`，常态箭头、悬停/聚焦原地切换 `×`、触屏直接显示，总宽度恒定且无按钮嵌套）。
- `ops/audit-logs`: 明确前端登录日志与操作日志页采用标准中文分页及每页条数切换（`10 / 20 / 50 / 100`，查询保留当前 `page_size`、重置恢复默认 `20`）、无 `view` 权限时隐藏整列操作列、统一时间格式与空值占位，以及筛选文本输入框与 `DateRangeFilter` 均提供框内右侧一键清除且仅更新筛选草稿、不自动发起查询。

## Impact

- **前端模块边界**：
  - 修改共享基座 `frontend/src/common/`：新增 `components/DataTableCard.tsx`、`components/DataTablePagination.tsx`、`components/ClearableInput.tsx`、`components/ClearableTextarea.tsx`，重构 `components/ClearableSelect.tsx` 与 `components/DateRangeFilter.tsx`。
  - 修改 `frontend/src/components/ui/select.tsx`（仅补充轻量 `data-slot="select-icon"` 标记以便样式精准控制，不引入任何业务逻辑或网络依赖）；`ui/input.tsx` 与 `ui/textarea.tsx` 保持纯原语不被魔改。
  - 修改业务模块 `frontend/src/modules/system/`（`UsersPage`、`RolesPage`、`DeptsPage`、`MenusPage`、`ProfilePage`、`LoginPage`、`UserFormDialog`、`RoleFormDialog`、`DeptFormDialog`、`MenuFormDialog`、`ResetPasswordDialog`、`TreeCheckboxPicker`）与 `frontend/src/modules/ops/`（`LoginLogsPage`、`OperationLogsPage`）。
  - 不新增或修改任何前端模块间 `requires` 依赖与对外 `index.ts` 导出面。
  - 修改 `frontend/eslint.config.js` 与对应单元测试（`frontend/tests/`）。
- **后端与契约影响**：
  - 不涉及任何后端代码改动、模块 `requires` / `api/` / `event/` 变更、数据库 Phinx 迁移、权限码、路由鉴权或既有分页/响应契约变更（后端既已支持 `page_size` 范围 `1..100`、默认 `20`）。
