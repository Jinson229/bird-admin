# Design

## Context

`bird-admin` 前端采用「`src/components/ui/` 纯原语层 -> `src/common/` 共享基座 -> `src/modules/<mod>/` 业务模块 -> `src/app/` 壳层装配」的分层架构，通过 `eslint-plugin-boundaries` 与 `import-x/no-cycle` 守住单向依赖边界。当前存在两类结构性问题：

1. **6 个表格页（`UsersPage`、`RolesPage`、`DeptsPage`、`MenusPage`、`LoginLogsPage`、`OperationLogsPage`）风格割裂**：
   - 新版 `shadcn/ui` 的 `Card` 已自带 `py-(--card-spacing)`（16px），但 `LoginLogsPage`、`OperationLogsPage` 及 `ProfilePage` 左侧卡片额外叠加了 `pt-6`（+24px）。
   - `ui/pagination.tsx` 原语默认英文 `Previous` / `Next`，`system` 分页页手传了中文并各自复制了页码计算逻辑，而 `ops` 两页漏传且只渲染当前 1 个页码；4 个分页页均写死 `page_size = 20`。
   - 表格外框（`rounded-lg` vs `rounded-md`、重复 `overflow-x-auto`）、时间格式化（`ops` 私有 `toLocaleString` vs 公共 `formatDateTime`）、空值占位（`-` vs `—`）、禁用态 Badge 颜色（`destructive` vs `secondary`）、查询按钮图标、刷新按钮禁用态以及操作列无权限隐藏均存在局部漂移。
2. **全站表单组件一键清除体系缺失与错位**：
   - 现有 `ClearableSelect` 与 `DateRangeFilter` 将清除按钮放在触发器外部兄弟位置，导致视觉突兀并在有/无值切换时产生工具栏宽度跳动。
   - 全站筛选栏、登录页、个人中心、用户/角色/部门/菜单/重置密码弹窗以及树形权限选择器搜索框内的文本、邮箱、电话、搜索、密码输入框与多行文本域普遍不支持一键清除。

后端已全面支持 `page_size` 范围 `1..100`（默认 `20`，越界返 422），本次变更为纯前端基座与页面收口，不改动任何后端接口、权限码、路由注册或模块对外 `index.ts` 导出面。

## Goals / Non-Goals

**Goals:**
- 在 `frontend/src/common/components/` 沉淀 `DataTableCard` 与 `DataTablePagination` 两个显式、强类型的轻量公共组件，统一 6 个表格页（分页表与树表）的视觉骨架、固定标准密度、中文分页与 `page_size`（`10 / 20 / 50 / 100`）切换交互。
- 参照 Ant Design 表单组件 `allowClear` 交互体系，在 `frontend/src/common/components/` 统一提供并完善 `ClearableInput`、`ClearableTextarea`、`ClearableSelect` 与 `DateRangeFilter`，使全站可编辑输入、文本域、可选下拉与日期范围选择器均具备一致的框内一键清除能力、零宽度抖动与无障碍焦点管理，同时保持 `src/components/ui/` 原语层纯净。
- 统一全站表格视觉细节（表头样式、固定标准密度、公共 `formatDateTime`、`—` 空值占位、`destructive` 统一禁用红 Badge、工具栏按钮与行操作列规则），并修复 `ProfilePage` 左侧卡片多余 `pt-6`。
- 在 `frontend/eslint.config.js` 增加 `no-restricted-imports` 规则与对应边界测试，从机制上禁止 `src/modules/*` 绕过公共分页组件直接导入 `@/components/ui/pagination`。

**Non-Goals:**
- 不引入前端或后端多语言（i18n）框架与双语词典；保持全站简体中文（公共文案收口在 `src/common/components/`，为未来按需接入留出单点入口）。
- 不引入 TanStack Table 等声明式重型表格抽象；各业务页面继续以显式 JSX 定义列与单元格，避免不可静态追踪的配置黑盒。
- 不提供运行时表格密度切换控件与本地偏好持久化（采用全站固定统一的标准密度）。
- 不为排序数字框（`type="number"`）、日期弹窗内时间微调框（`type="time"`）、必选下拉、复选框或开关增加一键清除。
- 不修改后端代码、API 契约、权限码或模块间依赖关系。

## Decisions

### 1. 模块目录结构、导出面与原语层隔离

- **原语层（`frontend/src/components/ui/`）**：
  - `select.tsx`：仅在 `SelectPrimitive.Icon` 渲染的 `ChevronDownIcon` 上补充 `data-slot="select-icon"` 标记，便于外部 `ClearableSelect` 精确控制图标显隐。
  - `input.tsx`、`textarea.tsx`、`pagination.tsx`：**保持原样不被魔改**，严禁在 `src/components/ui/` 中引入任何业务逻辑、状态上下文或中文化硬编码，确保 `shadcn` 原语纯净与可升级性。
- **共享基座层（`frontend/src/common/components/`）**：
  - `DataTableCard.tsx`（新增）：通用数据表格页面骨架组件，供 `system`、`ops` 及后续所有业务模块复用。
  - `DataTablePagination.tsx`（新增）：唯一分页复合组件，内部封装 `@/components/ui/pagination` 与 `@/components/ui/select`。
  - `ClearableInput.tsx`（新增）：参照 Ant Design `Input` / `Input.Password` 的框内一键清除封装，复用 `@/components/ui/input`。
  - `ClearableTextarea.tsx`（新增）：参照 Ant Design `Input.TextArea` 的框内右上角一键清除封装，复用 `@/components/ui/textarea`。
  - `ClearableSelect.tsx`（重构）：参照 Ant Design `Select` 的框内右侧嵌入式清除包装器。
  - `DateRangeFilter.tsx`（优化）：参照 Ant Design `RangePicker`，将外部清除按钮同步改为框内右侧嵌入。
- **业务模块对外契约**：
  - `frontend/src/modules/{system,ops}/index.ts` 与 `routes.tsx`：**保持完全不变**，不改变路由、菜单、权限挂载与模块对外导出面。

### 2. `DataTableCard` 骨架与固定标准密度设计

采用显式 Props 插槽而非黑盒配置对象，确保 TypeScript 严格静态追踪且同时兼容分页列表与树形表格：

```tsx
export interface DataTableCardProps {
  /** 筛选表单与右侧操作按钮区 */
  readonly toolbar: ReactNode;
  /** 可选工具栏下方内联校验提示（如日志页日期范围错误） */
  readonly alert?: ReactNode;
  /** 列表异步状态（与 TanStack Query 显式映射） */
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isEmpty: boolean;
  /** 状态视图插槽（复用 LoadingView / ErrorView / EmptyView） */
  readonly loadingView: ReactNode;
  readonly errorView: ReactNode;
  readonly emptyView: ReactNode;
  /** 可选底部翻页插槽（分页列表传 DataTablePagination，树表不传） */
  readonly pagination?: ReactNode;
  /** 表格内容（<Table>...</Table>） */
  readonly children: ReactNode;
}
```

- **外层结构固定**：`<Card><CardContent className="space-y-4">...</CardContent></Card>`（页面级间距交由页面外层统一管理），彻底消除 `pt-6` 漂移。
- **固定标准密度样式**：在表格包裹容器 `<div data-slot="data-table-container" className="overflow-hidden rounded-lg border ...">` 上通过后代选择器统一表头与单元格标准风格，无需魔改 `ui/table.tsx` 原语：
  - 表头 `thead`：`[&_thead]:bg-muted/40`，`th` 统一 `h-10 px-3 text-sm font-semibold text-foreground`（与正文同为 `14px`、以字重与前景色建立清晰层级，不弱于或小于表体文字）；
  - 表体 `td`：统一 `px-3 py-2.5 align-middle`；
  - 横向滚动完全交由 `Table` 原语自带的 `[data-slot="table-container"]`（`overflow-x-auto`）负责，移除 `ops` 页面多余的外层 `overflow-x-auto`。
- **内容排版与语义约定**：
  - 时间列：删除 `LoginLogsPage.tsx` 与 `OperationLogsPage.tsx` 内的局部 `formatDateTime`，统一导入 `@/common/utils/dateTime` 的 `formatDateTime`（默认回退 `—`）。
  - 空值占位：全站单元格空值统一使用 `—`（替换 `ops` 与 `UsersPage` 联系方式里的 `-`）。
  - 禁用态 Badge：将 `DeptsPage` 与 `MenusPage` 的禁用态 Badge 由 `variant="secondary"` 统一为 `variant="destructive"`（与 `UsersPage`、`RolesPage`、`ProfilePage` 一致）。
  - 工具栏与操作列：
    - 「查询」按钮统一带 `<Search aria-hidden="true" />` 图标、`variant="secondary"`；移除 `LoginLogsPage` / `OperationLogsPage` 用户名输入框内重复的 `InputGroup` 放大镜前缀，改为统一的 `ClearableInput`。
    - 刷新图标按钮统一在 `isFetching` 时设置 `disabled={isFetching}` 并旋转图标，防止并发连点。
    - 行操作列固定最右 `text-right`：`LoginLogsPage`（校验 `ops:login-log:view`）与 `OperationLogsPage`（校验 `ops:operation-log:view`）补齐 `hasAnyRowAction` 条件渲染，无权时隐藏整列表头与单元格；单轻操作保留直出 `ghost` `sm` 按钮，2 个及以上操作统一收纳至 `DropdownMenu` 且危险操作置底加分隔线。

### 3. `DataTablePagination` 与 `page_size` 状态分层和竞态保护

- **可选档位常量**：`export const DEFAULT_PAGE_SIZE = 20;`、`export const DATA_TABLE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;`（严格落在后端 `1..100` 白名单内，绝不触发 422）。
- **页码窗口算法**（纯函数，易于单测）：
  - 总页数 `<= 7`：直接展示 `1..totalPages`；
  - 总页数 `> 7`：始终展示首页 `1` 与末页 `totalPages`，当前页左右各保留 1 页，缺口处插入 `'ellipsis-left'` / `'ellipsis-right'` 并渲染 `PaginationEllipsis`（无障碍文案中文化为「更多页码」）。
- **文案与布局**：
  - 左侧：`共 {total} 条，第 {page} / {totalPages} 页` + `每页 [Select: 10/20/50/100] 条`（`Select` 的 `aria-label="每页条数"`，属于必选控件不套 `ClearableSelect`）；
  - 右侧：`Pagination`（`PaginationPrevious` 固定传 `text="上一页"`、`aria-label="上一页"`；`PaginationNext` 固定传 `text="下一页"`、`aria-label="下一页"`）。
  - 禁用态：当 `page <= 1` 或 `page >= totalPages`（或 `disabled` 为 true）时设置 `aria-disabled`、`tabIndex={-1}` 与 `pointer-events-none opacity-50`，且点击回调内做边界守卫。
- **状态分层与请求竞态**：
  - `page_size` 仅作为已应用服务端查询参数的一部分存于现有 `useTabPageState` 的 `query` / `appliedQuery` 中（不单独拆分本地重复 state）：
    - 切换 `page_size`：原子更新 `{ ...prevQuery, page: 1, page_size: nextSize }`，触发 TanStack Query 自动取消前序 `AbortSignal` 并发起新请求；
    - 点击「查询」：保留 `prev.query.page_size` / `prev.appliedQuery.page_size`，仅将 `page` 置 `1` 并应用筛选草稿；
    - 点击「重置」：恢复初始状态（`page: 1, page_size: 20` 及默认排序/筛选）；
    - 标签切换：依托既有 `TabsProvider` 内存快照自动保留每个标签独立的 `page_size`，关闭标签后自动重置。

### 4. 参照 Ant Design 的全站表单框内一键清除体系设计

统一以 Ant Design v5 表单组件的 `allowClear` 逻辑为准绳，建立清晰的组件分层与交互契约：

#### 4.1 组件对照矩阵

| 表单控件类型 | 封装组件 | 默认策略 | 定位与显隐规则 | 清除后语义 |
| --- | --- | --- | --- | --- |
| 文本 / 邮箱 / 电话 / 搜索 / 密码输入框 | `ClearableInput` | `allowClear = true` | 框内右侧垂直居中；有值（`len > 0`，含空格）且 `!disabled && !readOnly` 时常显 `×`；有清除态时输入框 `pr-7` | 值置 `''`、触发 `onChange` 与 `onClear`、焦点回 `<input>`、不提交表单；`type="search"` 屏蔽原生清除图标 |
| 多行文本域 | `ClearableTextarea` | `allowClear = true` | 框内右上角（`top-1.5 right-1.5`）；有值且 `!disabled && !readOnly` 时常显 `×`；有清除态时文本域 `pr-7` | 值置 `''`、触发 `onChange` 与 `onClear`、同步字数统计与脏状态、焦点回 `<textarea>` |
| 业务可选下拉框 | `ClearableSelect` | `clearable = true`（调用方按业务可空性启用） | 框内右侧复用下拉箭头槽位；桌面端有值常态展示箭头，`hover` / `focus-within` 原地切换为 `×`；触屏 `@media (hover: none)` 直接展示 `×` | 筛选恢复「全部/不限」不自动查询；可选表单字段映射 `null`；焦点回 `[data-slot="select-trigger"]`，不展开下拉 |
| 日期时间范围选择器 | `DateRangeFilter` | 内置开启 | 触发按钮框内右侧（日历图标在左侧）；有单/双边日期时间或坏输入草稿且 `!disabled` 时常显 `×`，触发器 `pr-8` | 清空起止时间与坏输入草稿，不展开日历弹窗、不自动查询，焦点回 `triggerRef` |
| 排序数字 / 时间微调 / 必选下拉 / 复选框 / 开关 / 禁用只读项 | 原语直接渲染 | 不支持 | 不渲染清除入口 | 遵守既有校验、禁用与权限约束 |

#### 4.2 `ClearableInput` 与 `ClearableTextarea` 实现策略

- **Props 与样式透传**：
  - 继承 `React.ComponentProps<'input'>` / `React.ComponentProps<'textarea'>`，新增 `allowClear?: boolean`（默认 `true`）、`clearLabel?: string`（默认 `'清除输入'`）、`onClear?: () => void`、`wrapperClassName?: string`；
  - 容器 `div[data-slot="clearable-input"]`（或 `clearable-textarea`）默认 `relative flex w-full items-center`；当业务在筛选栏传入宽度类（如 `className="w-36"` 或 `min-w-32 flex-1`）时，通过显式 `wrapperClassName` 或将布局宽度放在容器、内部控件固定 `w-full`，保证外部布局宽度与原先完全一致且零抖动。
- **受控与 `react-hook-form` 双模式同步**：
  - **受控模式**（`value !== undefined`，如列表筛选栏、`TreeCheckboxPicker`、`Controller`）：由 `String(value).length > 0` 直接派生 `hasValue`，零额外同步成本。
  - **非受控模式**（`value === undefined`，如简单 RHF `register()` 表单）：内部维护 `hasValue` 布尔状态（由 `defaultValue` 初始化，在 `onChange` / `onInput` 时更新，并在 `useLayoutEffect` 挂载时读取一次 DOM `el.value.length > 0` 同步浏览器自动填充或初始值）；
  - **编程式 `reset()` / `setValue()` 表单强制走受控**：对于存在 `reset(values)`（`ProfilePage` 基础资料/密码重置）或 `setValue('route_path', ...)`（`MenuFormDialog` 快捷路由预设回填）的字段，统一通过 RHF `Controller` 传入受控 `value` / `onChange`，彻底避免非受控 DOM 静默改值导致清除按钮显隐与字段值脱节。
- **事件派发与焦点体验（对齐 Ant Design）**：
  - 点击清除按钮触发 `onMouseDown={(e) => e.preventDefault()}`，防止点击前输入框先 `blur` 引发一帧 `onBlur` 必填校验报错闪烁；
  - `handleClear` 调用原生值 setter（`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set` / `HTMLTextAreaElement.prototype`）写入 `''` 并派发 `new Event('input', { bubbles: true })`，使 React 受控 `onChange` 与 RHF `register()` 的 `onChange` 均按标准原生事件链收到 `target.value === ''`，随后调用可选 `onClear?.()` 并将焦点归位至控件 `ref.current?.focus()`；
  - `type="search"` 在输入框样式中追加 `[&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden`，隐藏 WebKit/Chromium 原生清除按钮，杜绝双 `×`；
  - `type="password"`（`LoginPage`、`UserFormDialog`、`ResetPasswordDialog`、`ProfilePage`）统一使用 `ClearableInput`，仅支持一键清空不暴露明文；预留右侧附加区位顺序约定（若未来新增明暗文切换图标，清除按钮置于切换图标左侧）。

#### 4.3 `ClearableSelect` 框内替换箭头位（对齐 Ant Design `Select`）

```tsx
<div
  ref={containerRef}
  data-slot="clearable-select"
  data-clear-visible={showClear ? 'true' : undefined}
  className={cn(
    'group/clearable-select relative inline-flex items-center',
    // 桌面端悬停或键盘聚焦时隐藏原下拉箭头；触屏无 hover 设备有值时直接隐藏原箭头让位给清除按钮
    showClear &&
      'hover:[&_[data-slot=select-icon]]:opacity-0 focus-within:[&_[data-slot=select-icon]]:opacity-0 [@media(hover:none)]:[&_[data-slot=select-icon]]:opacity-0',
    className
  )}
>
  <div className="min-w-0 flex-1">{children}</div>
  {showClear ? (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={clearLabel}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={handleClear}
      className={cn(
        'absolute inset-y-0 right-1.5 z-10 my-auto size-5 rounded-sm text-muted-foreground transition-[opacity,color,background-color] hover:bg-muted hover:text-foreground active:not-aria-[haspopup]:translate-y-0',
        // 常态隐匿不挡点击，悬停/键盘聚焦或无 hover 触屏设备显现并可交互
        'pointer-events-none opacity-0',
        'group-hover/clearable-select:pointer-events-auto group-hover/clearable-select:opacity-100',
        'group-focus-within/clearable-select:pointer-events-auto group-focus-within/clearable-select:opacity-100',
        '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100'
      )}
    >
      <X className="size-3.5" aria-hidden="true" />
    </Button>
  ) : null}
</div>
```

- **合法 DOM 与可访问性**：清除按钮始终作为 `SelectTrigger` 的独立兄弟 `<button>` 存在（绝不嵌套在触发器内）；常态下拉框聚焦后，用户可顺畅按 `Tab` 到达该清除按钮（因 `group-focus-within` 立即使其可见并可交互）；点击或按 `Enter`/`Space` 触发清除后不展开下拉、不提交表单，焦点立即回到 `[data-slot="select-trigger"]`。
- **零宽度抖动**：`SelectTrigger` 右侧原本即包含 `pr-2`（8px）+ `size-4`（16px）箭头 + `gap-1.5`（6px），绝对定位 `right-1.5` + `size-5`（20px）精准落于原箭头位，表单弹窗中 `<ClearableSelect className="w-full">` 与筛选栏固定宽下拉框均无需改动宽度。

#### 4.4 `DateRangeFilter` 框内右侧内嵌

- 将外层 `div[data-slot="date-range-filter"]` 改为 `relative inline-flex max-w-full items-center`（移除外部 `gap-1` 独立按钮占位）。
- 触发按钮在 `hasAnyValue && !disabled` 时增加 `pr-8` 为框内右侧清除按钮预留空间，避免截断后的起止时间文案与 `×` 重叠；清除按钮通过 `inset-y-0 right-1.5 my-auto` 绝对定位于框内右侧（规避 `-translate-y-1/2` 与 `Button` 按压 `translate-y-px` 冲突），仍为 `PopoverTrigger` 之外的独立兄弟 `<button>`（杜绝嵌套），点击后清空草稿并回焦 `triggerRef.current`，不展开日历弹窗且不自动查询。

#### 4.5 全站业务表单字段接入范围清单

- **6 个列表/树表筛选栏**：
  - `UsersPage`：用户名、昵称 (`ClearableInput`)；部门、角色、状态 (`ClearableSelect`)；排序字段/方向保持必选 `Select`。
  - `RolesPage`：角色编码、角色名称 (`ClearableInput`)；数据范围、状态 (`ClearableSelect`)；排序字段/方向保持必选 `Select`。
  - `DeptsPage`：部门名称 (`ClearableInput`)；状态 (`ClearableSelect`)。
  - `MenusPage`：标题/标识/路径 (`ClearableInput`)；类型、状态 (`ClearableSelect`)。
  - `LoginLogsPage`：用户名（替换原 `InputGroup`）、客户端 IP、链路 ID (`ClearableInput`)；动作、结果 (`ClearableSelect`)；时间范围 (`DateRangeFilter`)。
  - `OperationLogsPage`：用户名（替换原 `InputGroup`）、请求路径、状态码、客户端 IP (`ClearableInput`)；方法 (`ClearableSelect`)；时间范围 (`DateRangeFilter`)。
- **页面与弹窗表单**：
  - `LoginPage`：用户名、密码 (`ClearableInput`)。
  - `ProfilePage`：昵称、手机号、邮箱、当前密码、新密码、确认新密码 (`ClearableInput` + `Controller` 确保 `reset()` 同步)；自我简介 (`ClearableTextarea` + `Controller` 确保字数统计与 `reset()` 同步)。
  - `UserFormDialog`：新建用户名、初始密码、昵称、邮箱、联系电话 (`ClearableInput`)，备注 (`ClearableTextarea`)，所属部门 (`ClearableSelect`)；编辑态只读禁用用户名、账号状态保持不可清除。
  - `RoleFormDialog`：角色编码（新建可清、编辑禁用自动不显）、角色名称 (`ClearableInput`)，备注 (`ClearableTextarea`)；排序号 (`type="number"`)、数据范围、状态不可清除。
  - `DeptFormDialog`：部门名称 (`ClearableInput`)，备注 (`ClearableTextarea`)，上级部门 (`ClearableSelect`)；排序号 (`type="number"`)、状态不可清除。
  - `MenuFormDialog`：稳定标识（新建可清、编辑禁用自动不显）、显示标题、前端路由路径（`Controller` 同步快捷路由 `setValue` 回填）(`ClearableInput`)；上级目录、白名单图标、权限码 (`ClearableSelect`，受条件必选与授权禁用约束)；节点类型、排序号 (`type="number"`)、状态、快速绑定预设路由不可清除。
  - `ResetPasswordDialog`：新密码、确认新密码 (`ClearableInput`)。
  - `TreeCheckboxPicker`：顶部搜索框 (`ClearableInput type="search"`)。
  - `GlobalSearchDialog`：已通过 `CommandInput` 的 `endAddon` 实现框内清除与 `Esc` 快捷键提示，保持既有体验不变。

### 5. ESLint 机械防漂移门禁

- 在 `frontend/eslint.config.js` 中针对 `files: ['src/modules/**/*.{ts,tsx}']` 增加 `no-restricted-imports` 规则：
  - 禁止从 `@/components/ui/pagination`（及相对路径导入 `components/ui/pagination`）直接导入，错误提示明确指引改用 `@/common/components/DataTablePagination`。
- 允许 `src/common/**` 正常导入 `@/components/ui/pagination`（供 `DataTablePagination` 封装）。
- 在 `frontend/tests/eslint-boundaries.test.ts` 中新增对应单测，验证业务模块直引 `ui/pagination` 被拒、而 `src/common/` 封装与业务模块引用 `DataTablePagination` 放行。

## Risks / Trade-offs

- **风险 1：`react-hook-form` 编程式 `reset()` / `setValue()` 导致非受控 `ClearableInput` 清除按钮显隐漂移**
  - *缓解*：存在 `reset()`（`ProfilePage`）或外部联动 `setValue()`（`MenuFormDialog` 的 `route_path`）的表单字段统一通过 RHF `Controller` 以受控 `value` 接入 `ClearableInput` / `ClearableTextarea`；对于仅由用户输入的 `register()` 表单，内部通过标准原生 `input` 事件同步状态并由单测覆盖清空与提交流程。
- **风险 2：`type="search"` 输入框在 Chrome/Safari 下出现浏览器原生清除图标与自定义 `×` 双重叠加**
  - *缓解*：`ClearableInput` 内置 `[&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden`，统一只展示组件自身风格一致的清除按钮。
- **风险 3：触屏或纯键盘用户无法触发 CSS `:hover` 导致 `ClearableSelect` 清除按钮不可见**
  - *缓解*：`ClearableSelect` 同时支持 `group-focus-within`（键盘聚焦触发器即显现且可 Tab 到达）以及 `@media (hover: none)`（触屏设备有值直接显示 `×`），兼顾桌面端清爽视觉与全终端可用性。
- **风险 4：`DateRangeFilter` 内嵌清除按钮后长日期文案截断重叠**
  - *缓解*：触发按钮内文案保留 `truncate` 与完整 `title` 提示，有值且未禁用时追加 `pr-8` 确保省略号止于 `×` 左侧。
- **风险 5：既有测试对分页结构、按钮文案或 `ClearableSelect` / `Input` 布局的断言需同步更新**
  - *缓解*：改造前核查 `ops-module-pages.test.tsx`、`system-module-pages.test.tsx`、`system-roles-datascope.test.tsx`、`system-dept-menu-pages.test.tsx`、`clearable-select-and-date-range.test.tsx`、`navigation-filter-experience.test.tsx`、`profile-page.test.tsx`、`login-page.test.tsx` 等现有测试，确认行为断言与新规范一致并补齐新增用例。
- **权衡：固定标准密度 vs 可切换密度**
  - 当前确认采用固定统一标准密度，降低视觉与状态维护复杂度；因样式已收敛在 `DataTableCard` 一处，未来如需开放密度切换，仅需在该组件增加单一 `data-density` 开关即可平滑演进。
