# Design

## Context

详见 `proposal.md` 的动机与范围。当前后端基于 PHP 8.5+ / Webman 2.x（Workerman 常驻内存）、无 ORM（`BaseTable` + Query Builder）与严格三层架构；前端基于 React 19 / TypeScript（strict）/ Rsbuild 2.x / Tailwind CSS / shadcn/ui，并由 Pest Architecture Tests 与 ESLint `eslint-plugin-boundaries` 强制守住模块化单向依赖边界。

调研代码库发现两处关键框架约束需要在设计期显式化解：
1. Webman 原生 `support\Translation` 底层持有静态 `Symfony\Component\Translation\Translator` 单例；若在请求期调用 `setLocale()`，在 Workerman 常驻内存（含潜在并发协程或异常提前返回）下存在跨请求语言污染风险。
2. `webman/validation` 的 `ValidationFactory::getFactory()` 在首次调用时创建并静态缓存单一 `Illuminate\Validation\Factory`（固定首次读取的 `locale`），不会随每个 HTTP 请求的 `Accept-Language` 切换校验消息语言。

## Goals / Non-Goals

**Goals:**
- 建立默认提供简体中文（`zh-CN` / 后端 `zh_CN`）与英文（`en-US` / 后端 `en`）的前后端全链路多语言架构，所有新增/既有接口、422 校验明细、异常提示、动态导航菜单、SSE 登录欢迎通知及前端界面均能无缝切换语言。
- 严格遵循 Workerman 常驻内存安全与项目架构铁律：零请求级静态属性、禁 `readonly`、禁魔术方法代理、不引入 ORM/Repository/冗余 DTO、优先复用 `support\Translation` 与 `webman/validation` 原生语言包。
- 严格维持现有前后端模块化边界：不新增跨模块 `requires` / `api/` / `event/` 依赖，不修改任何数据库表结构（零 Phinx 迁移）。

**Non-Goals:**
- 不提供第三种及更多语言的翻译文案（架构天然可扩展，默认仅交付中文与英文）。
- 不将用户语言偏好持久化到数据库 `sys_user` 表（偏好仅存浏览器 `localStorage`）。
- 不在 `sys_menu` 增加多语言列或在菜单管理弹窗内提供多语言表单编辑（采用方案 A1：内置菜单按 `code` 翻译，手工改名/自定义菜单保留原库 `title`）。
- 不翻译用户录入的业务实体名称（如部门名、角色名、管理员昵称/备注等）。

## Architecture Overview

```text
+-------------------------------------------------------------------------+
|                           Frontend (React 19)                           |
|                                                                         |
|  localStorage > navigator.language > zh-CN                              |
|         |                                                               |
|         v                                                               |
|  [i18next + I18nProvider] ---同步---> <html lang> + localeBridge        |
|    |          |          |                                              |
|    |          |          +---> httpClient & SseClient (Accept-Language) |
|    |          +--------------> LanguageSwitcher (顶栏 + 登录页)          |
|    +-------------------------> common / system / ops 命名空间            |
|                                + 导航展示树 + 切语言/认证完成后的语言校正  |
+------------------------------------+------------------------------------+
                                     | HTTP / SSE
                                     | Req: Accept-Language: zh-CN | en-US
                                     | Res: Content-Language: zh-CN | en-US
                                     v
+-------------------------------------------------------------------------+
|                      Backend (Webman 2.x / Workerman)                   |
|                                                                         |
|  RequestIdMiddleware -> CorsMiddleware(放行 Accept-Language)             |
|         -> LocaleMiddleware (解析绑定 Webman\Context RequestLocale)      |
|         -> AuthMiddleware -> OperationAuditMiddleware -> Permission...  |
|                                                                         |
|  [Translator] (复用 support\Translation::instance(), 显式传 $locale)     |
|    ^-- 启动期只读加载: resource/translations/ + module/<mod>/lang/       |
|                                                                         |
|  [BaseValidator] (按 locale 维护独立只读 Illuminate\Validation\Factory)  |
|  [MenuService]   (A1: 未改名内置菜单按 code 译文; 保留 title + display_title)
+-------------------------------------------------------------------------+
```

## Decisions

### 1. 后端请求级语言上下文与中间件顺序（`RequestLocale` + `LocaleMiddleware`）
- **决策**：在 `backend/app/common/i18n/` 新增 `RequestLocale` 与 `LocaleMiddleware`。
  - `RequestLocale` 完全沿用 `AuthContext` 的 `Webman\Context` 绑定模式（`Context::set('bird.locale', $locale)`），提供 `supported()`、`normalize(string $raw)`、`toHttpTag(string $locale)`、`bind(string $locale)`、`current()`（无请求上下文如 CLI/单元测试时回退 `config('translation.locale', 'zh_CN')`）。
  - 受支持语言白名单：`zh_CN`（HTTP 标签 `zh-CN`）与 `en`（HTTP 标签 `en-US`）。`Accept-Language` 解析器按 RFC 9110 `q` 权重降序解析，匹配主语言子标签（`zh` -> `zh_CN`，`en` -> `en`），非法或未命中回退 `zh_CN`。
  - `backend/config/middleware.php` 中间件顺序调整为：
    1. `RequestIdMiddleware`
    2. `CorsMiddleware`（`ALLOW_HEADERS` 补入 `Accept-Language`，`Access-Control-Expose-Headers` 补入 `Content-Language`）
    3. `LocaleMiddleware`（置于 `AuthMiddleware` 之前，确保 401/403/422 认证授权及校验失败均能按请求语言返回，并在响应头写入 `Content-Language`）
    4. `AuthMiddleware`
    5. `OperationAuditMiddleware`
    6. `PermissionMiddleware`
  - `Handler::render()` 在异常路径同样通过 `RequestLocale::resolveFromRequest($request)` 兜底解析（兼容在 `LocaleMiddleware` 之前抛出的异常），并附带 `Content-Language` 响应头。
- **替代方案与取舍**：直接调用 `support\Translation::setLocale()` 存在常驻内存串语言风险，且难以保证异常路径清理干净；采用 `Webman\Context` 请求级存储 + 每次显式传 `$locale` 彻底无状态共享风险。

### 2. 后端翻译器与模块语言包启动期装配（`Translator` + `ModuleRegistry`）
- **决策**：
  - `backend/composer.json` 显式添加 `symfony/translation` 直接依赖（版本约束与当前 vendor 对齐），确保静态分析与依赖声明完整。
  - `backend/app/common/i18n/Translator.php` 作为显式具名方法的薄封装（无任何 `__callStatic` 等魔术方法）：
    - 复用 Webman 原生 `support\Translation::instance()`（只读加载 `backend/resource/translations/{zh_CN,en}/common.php`）；
    - 提供 `registerModuleDirectory(string $moduleName, string $langDir)`，在 `ModuleRegistry` 启动期装配阶段，把 `app/module/<mod>/lang/{zh_CN,en}/*.php` 一次性注册到 Symfony `Translator` 实例（domain 规则：`common`、`system`、`ops` 或 `<module>.<file>`，具体统一为：`common.php` -> domain `common`，`app/module/system/lang/{locale}/messages.php` -> domain `system`，`app/module/system/lang/{locale}/menus.php` -> domain `system_menus`，`app/module/system/lang/{locale}/validation.php` -> domain `system_validation` 等清晰显式常量）；
    - 提供 `trans(string $key, array $parameters = [], string $domain = 'common', ?string $locale = null): string` 与 `has(string $key, string $domain = 'common', ?string $locale = null): bool`，每次调用显式传递 `$targetLocale = $locale ?? RequestLocale::current()`。
  - `ModuleRegistry` 扩展模块清单可选字段 `'lang' => __DIR__ . '/lang'`（缺省时若模块根下存在 `lang/` 目录亦可显式声明，强制校验若声明非空 `lang` 则必须为合法存在目录，否则启动期抛 `ModuleConfigException` fail-fast）。
- **替代方案与取舍**：自写数组加载器会重复造轮子且违背「优先复用 Webman 原生能力」原则；直接复用 `support\Translation::instance()` + `PhpFileLoader` 同时享受 Symfony 占位替换、回退链与启动期一次性缓存。

### 3. `BaseValidator` 按 locale 隔离校验工厂（破解 `webman/validation` 单例语言陷阱）
- **决策**：
  - `BaseValidator` 不再仅依赖 `ValidationFactory::getFactory()` 的单一全局实例，而是在 `app/common/validation/LocalizedValidationFactory.php` 中按受支持 locale 白名单（仅 `zh_CN` 与 `en` 两个只读键值，不随任意请求增长，绝不存储请求级可变状态）构建/复用独立 `Illuminate\Validation\Factory`：
    - 复用 `webman/validation` 自身的 `vendor/webman/validation/resources/lang/{zh_CN,en}/validation.php` 与项目 `resource/translations/{zh_CN,en}/validation.php`（覆盖/补充自定义规则与通用属性名）；
    - 保留 `BaseValidator` 子类覆写 `messages()` 与 `attributes()` 动态方法的能力（在 `validate()` 执行时调用 `Translator::trans()` 解析当前请求的字段友好名与自定义校验文案）；
    - 各校验器（`PaginationValidator`、`LoginValidator`、`UserValidator`、`DeptValidator`、`MenuValidator`、`RoleValidator`、`ProfileValidator`、`ChangePasswordValidator`、`ResetPasswordValidator`、`AuditTimeRangeValidator` 等）中所有硬编码英文消息统一改用 `Translator::trans()`。
- **替代方案与取舍**：每次校验前调用单一 `Translator::setLocale()` 存在协程切换/异常中断污染隐患；为 2 种语言各持一个只读 `Factory` 实例内存开销极小且并发零竞争。

### 4. 内置菜单多语言（方案 A1：后端单一数据源，零表结构变更）
- **决策**：
  - `sys_menu` 表结构完全不变；`module.php` 的 `menus` 清单保持原中文 `title` 作为默认基准值（同时继续服务 `system:sync-menus`）。
  - 各模块在其 `lang/{zh_CN,en}/menus.php` 中以菜单 `code` 为键维护中英文默认标题（例如 `'system' => 'System'`、`'system.users' => 'Administrators'`、`'ops.login_logs' => 'Login Logs'`）。
  - 在 `MenuService` 新增纯解析方法 `resolveDisplayTitle(string $code, string $dbTitle, ?string $locale = null): string` 与自定义判别方法 `isCustomTitle(string $code, string $dbTitle): bool`：
    1. 从 `ModuleRegistry` 查该 `code` 是否存在模块清单声明的默认 `title`；若不存在（运维自定义菜单），判定 `is_custom_title = true` 并直接返回 `$dbTitle`；
    2. 比对 `$dbTitle` 与模块清单默认 `title`：若不相等（说明运维手工改过名），判定 `is_custom_title = true` 并直接返回 `$dbTitle`；
    3. 若相等，判定 `is_custom_title = false`，从所属模块 `menus` domain 查找 `$code` 在当前 `$locale` 下的译文，命中则返回译文，缺失则回退 `$dbTitle`。
  - 接口输出语义清晰分工：
    - 导航树接口（`AuthService::login()`、`AuthService::me()` 通过 `MenuService::buildNavigationTree()`）将 `title` 设为 `resolveDisplayTitle(...)`，并附带只读布尔字段 `is_custom_title`（向后兼容增量字段），供前端在 `refreshUser()` 失败降级时区分内置译文与运维手工改名；
    - 菜单管理接口（`GET /api/v1/system/menus`、`GET /api/v1/system/menus/{id}`）保留 `title` 为数据库原值（供编辑弹窗绑定与提交，确保英文模式下编辑 `sort`/`visible` 等字段时不会误将英文译文覆盖入库），并新增只读 `display_title` 字段（供菜单树表格与父节点选择器展示）；
    - 角色授权菜单最小选项接口（`GET /api/v1/system/roles/grant-options`，由同模块内 `RoleService::listGrantOptions()` 组装）直接复用 `MenuService::resolveDisplayTitle()`（不产生跨模块依赖，且严格保留「仅需认证 + `system:role:create` 或 `system:role:update`、不依赖 `system:menu:list`」的权限契约），保留原库 `title` 并新增只读 `display_title` 字段供前端 `RoleGrantMenuNode` 与 `RoleFormDialog` 展示；
    - `GET /api/v1/system/menus` 的 `title` 筛选同时匹配原库 `title` 与当前语言的 `display_title`（不区分大小写）。
- **替代方案与取舍**：若改表结构加 `title_i18n` JSON 列（方案 A2），需新增迁移、改写同步命令与编辑弹窗表单，超出当前需求；方案 A1 零迁移成本、不破坏运维手工改名能力，且后端单一数据源保证导航树、菜单管理与角色授权树三个接口对所有客户端自洽。

### 5. `#[AuditLog]` 稳定动作 key 与历史记录兼容
- **决策**：
  - 将 `system` 全部控制器上的 `#[AuditLog('...')]` 改为语义稳定英文 key（如 `system.role.create`、`system.user.reset_password`、`system.menu.sync`、`system.auth.update_profile` 等），不再把中文写死在注解中。
  - 后端 `OperationAuditMiddleware` 与 `ops_operation_log` 表结构完全不变，继续原样存储 `action_label`。
  - 前端 `ops` 语言包在 `auditActions` 映射表提供全部标准 key 的中英文译文；渲染时调用 `t(`ops:auditActions.${label}`, { defaultValue: label })`——命中则显示当前语言名称，遇到数据库历史遗留中文记录或未来新模块未补充译文时原样回退显示。

### 6. 前端 `i18next` + `react-i18next` 架构与模块边界守卫
- **决策**：
  - 目录结构与职责：
    - `frontend/src/common/i18n/types.ts`：定义 `SupportedLocale = 'zh-CN' | 'en-US'`、`ModuleLocales` 类型。
    - `frontend/src/common/i18n/localeBridge.ts`：复刻 `src/common/http/authBridge.ts` 的无环显式桥接模式，提供 `getActiveLocale()` 给 `httpClient` 与 `SseClient` 注入 `Accept-Language`，彻底避免 `http -> i18n -> ...` 潜在循环导入。
    - `frontend/src/common/i18n/index.ts`：显式初始化 `i18next` 实例（挂载 `initReactI18next`），仅内置 `common` 命名空间的 `zh-CN` / `en-US` 资源；实现语言解析优先级 `localStorage('bird_admin_locale')` > `navigator.language`（`en*` -> `en-US`，否则 `zh-CN`）> `zh-CN`；导出 `registerModuleLocales(modules)` 供装配层注册业务模块命名空间。
    - `frontend/src/common/i18n/I18nProvider.tsx`：包裹 `I18nextProvider`，在初始化与 `setLocale(nextLocale)` 中**必须先同步更新 `localeBridge`、写入 `localStorage` 与更新 `document.documentElement.lang`**，再调用 `i18n.changeLanguage(nextLocale)` 更新 React 状态，确保随后同一渲染周期内发起的任何 React Query 请求与 `refreshUser()` 均携带最新 `Accept-Language`；暴露显式 `useLocale()` hook（返回 `{ locale, setLocale, supportedLocales }`）。
    - `frontend/src/common/i18n/LanguageSwitcher.tsx`：基于既有 shadcn/ui `DropdownMenu` + `Button`（`variant="ghost"`、`size="icon"`，使用 `Languages` 图标），提供「简体中文」「English」切换项与勾选标识；挂载于 `AdminLayout` 顶栏（全屏按钮与主题切换之间）及 `LoginPage` 右上角。
  - 模块注册表扩展（`src/common/module/types.ts` & `registry.ts`）：
    - `ModuleDefinition` 新增可选 `locales?: Readonly<Record<SupportedLocale, Record<string, unknown>>>` 与 `menuTitleKeys?: Readonly<Record<string, string>>`；后者以后台菜单 `code` 映射显式命名空间翻译键（如 `system` -> `system:menus.system`、`system.users` -> `system:menus.users`），覆盖 `system` 与 `ops` 全部内置导航目录和页面，含无路由的目录节点。
    - `AppRouteDefinition` 新增可选 `titleKey?: string`，`MenuItemDefinition` 与 `AccountActionDefinition` 新增可选 `labelKey?: string`（保留 `title`/`label` 向后兼容回退）。
    - `src/modules/index.ts`（或 `AppProviders` 启动时）调用 `registerModuleLocales(appModuleRegistry.modules)`，使每个业务模块自动拥有与其 `name` 同名的独立命名空间（`system`、`ops`）；注册表聚合只读 `menuTitleKeys`，重复 `code` 声明明确报错而非静默覆盖。资源与映射仅经模块 `index.ts` 导出，`src/common/*` 零导入 `src/modules/*`，完全通过 `eslint-plugin-boundaries` 检查。
  - 切语言联动、在途查询隔离与标题降级机制：
    - **在途查询防复用与缓存隔离**：仅调 `invalidateQueries()` 不足以保证首次查询仍在途时切换到新语言请求。因此所有响应内容依赖语言的服务端查询（`MenusPage` 的 `['system', 'menus', 'tree', locale, ...]`、`RolesPage` 的 `['system', 'roles', 'grant-options', locale]` 以及菜单详情查询等）**必须将当前 `locale` 纳入 `queryKey`**；查询函数透传 `AbortSignal`，取消或隔离旧语言请求，并以新 `Accept-Language` 发起独立请求，迟到的旧语言响应绝不污染新语言缓存与展示；写操作仍使用前缀键 `invalidateQueries({ queryKey: ['system', 'menus'] })` 与 `['system', 'roles', 'grant-options']` 一次性失效所有语言版本。角色表单不因新语言查询的 pending/error 状态卸载，详见决策 7。
    - **动态菜单载荷语言显式透传**：`httpClient.requestWithMeta()` 解析 `Content-Language` 并保留本次实际发出请求的 `Accept-Language` 快照；登录 API、当前用户 API 及 `AuthProvider` 默认拉取器均使用这一带元数据入口。将映射后的用户与规范化 `menusLocale` 通过有类型的登录结果/当前用户结果传入 `setSession`、恢复与 `refreshUser()`，不得在 `.get()`/`.post()` 解包时丢弃元数据，也不得从全局“最后一次响应”或响应到达时的活动语言推断。`menusLocale` 优先取有效响应头，缺失时取该请求快照；未提供元数据的既有测试夹具默认视为匹配。用户、菜单及其语言在同一会话/请求有效性守卫下原子更新。
    - **整棵导航展示树与统一标题解析**：在 `src/common/navigation/` 提供共享纯解析器，输入权威 `user.menus`、`menusLocale`、当前语言与注册表元数据，派生只读展示树，不修改认证载荷或伪造 `menusLocale`。
      - 当 `menusLocale` 未设置或与当前语言相同时，目录与页面均优先使用后端 `title`；当语言失配时，`isCustomTitle === true` 始终保留后端标题，其余节点优先按 `code` 查目标语言下的 `menuTitleKeys` 译文（目录无需路由），页面再尝试目标语言的路由 `titleKey` / 静态菜单 `labelKey`，缺少译文或未知节点最终保留原后端标题，绝不显示原始翻译键。
      - 保留后端树的层级、顺序、ID、`code`、路径、权限与可见性；映射仅提供标题，不从静态菜单重建或补入节点。`menus: []` 保持空树，仅缺失 `user.menus` 时沿用既有静态菜单兼容路径；无动态节点匹配的页面继续按注册路由/静态菜单信息解析名称。
      - `AdminLayout` 的侧边栏与目录面包屑、`menuSearch.ts` 的候选标题/祖先路径/`searchText`、`pageTitle.ts`、`TabsProvider` 及 `document.title` 全部消费同一解析结果，不各自直接读取过期 `node.title`；将当前语言、`menusLocale` 与动态树纳入派生依赖。当前语言刷新成功后立即重新优先采用后端标题，保留标签列表、筛选草稿与滚动位置。
    - **认证完成与切语言的导航校正协调器**：在已认证的首次挂载、登录完成、启动恢复完成、账号/会话变化及语言变化时，比较权威 `menusLocale` 与当前语言；已匹配（或兼容夹具未提供语言）不额外请求，失配才以当前语言调用 `refreshUser()`，覆盖登录/恢复请求在途时切语言、随后才进入后台的情况。
      - 以会话世代/令牌与目标语言标识一轮自动校正，在认证层或稳定协调状态中保存“在途/已尝试”标记，普通渲染、`menusLocale` 更新与壳层重新挂载不清除；发请求前登记，保证同一轮只触发一次。网络/5xx 失败保留有效会话、显示非阻塞告警且不因失配持续存在循环重试；显式重试或下一次语言/会话变化允许建立新一轮。
      - 复用 `AuthProvider` 既有会话世代与单调刷新序号隔离迟到响应；现有 `refreshUser()` 的局部 `AbortController` 并未保存供下一次刷新取消，不能假定已经主动中止旧请求。保持序号隔离，并对协调请求增加目标语言/轮次守卫，过期成功或失败回调不得回写当前用户、`menusLocale`、告警或标题；有效的当前 401 仍按既有会话失效规则处理。
  - 表单 Zod 校验与已有错误重校验策略：
    - 所有静态导出的 Zod schema（`loginFormSchema`、用户/角色/部门/菜单/个人资料/改密/重密等）重构为 `createXxxFormSchema(t)` 工厂函数并在组件内 `useMemo(() => createXxxFormSchema(t), [t])` 生成传入 `zodResolver`。
    - 因 React Hook Form 替换 `resolver` 引用不会自动刷新 `formState.errors` 中已显示的旧语言错误，在 `src/common/forms/useRevalidateErrorsOnLocaleChange.ts` 提供统一显式 Hook：
      1. 监听 `locale` 变化（跳过首次挂载）；
      2. 若当前表单处于提交中或外部提交锁激活（`isSubmitting || isSubmitLocked`），直接跳过，绝不干扰防重复提交锁；
      3. 递归收集 `formState.errors` 中存在且 `error.type !== 'server'`（排除 `applyApiValidationErrors` 回填的后端 422 服务端错误）的叶子字段路径；
      4. 仅当存在至少一个已出错客户端字段时，调用 `void trigger(erroredFieldNames)` 精准重校验这些出错字段——**不调用 `reset()`、不触发未出错/未触碰字段报错、完整保留用户输入值与 `dirty` 状态**。
  - 日期组件与格式化：
    - `DateRangeFilter` 根据当前 `locale` 切换 `react-day-picker/locale`（`zhCN` / `enUS`）、月份标题格式（中文 `YYYY年M月` vs 英文 `Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' })`）、快捷范围选项文本与错误文案；
    - `dateTime.ts` 保持数字 ISO 友好格式 `YYYY-MM-DD HH:mm:ss`（跨语言一致可读），其余自然语言提示（如运行时长、空值说明、状态标签）全部迁入 `common`/`ops`/`system` 命名空间。

### 7. 角色表单与语言相关授权选项的生命周期分离
- **决策**：`RoleFormDialog` 对同一新建/编辑操作保持一个稳定表单实例，初始角色详情未就绪时仍可展示详情加载/错误态；表单初始化后，语言切换及授权选项 pending/error/retry 不替换或卸载 `RoleFormBody`。角色详情不因 `locale` 改变重新拉取，表单 key 不随语言、选项状态或 `dataUpdatedAt` 变化；换角色或关闭后重新打开继续沿用既有初始化行为。
  - 将菜单/部门选项的加载提示、错误与重试放在授权树区域；当前语言选项加载中或失败时保持保存禁用，继续尊重角色查看/编辑权限、节点 `selectable` 与外层提交/关闭锁。
  - 不因临时空选项调用表单 `reset()`、重新应用默认值或裁剪已选 ID；完整保留角色字段、`menu_ids`、`dept_ids`、`data_scope`、dirty/touched 与字段错误。已有客户端错误仅按共享重校验机制更新文案，服务端错误与提交锁不受影响。
  - 新语言选项就绪后仅更新树标题与选项可用状态，勾选由原表单值驱动；重试与失败均不丢失草稿，不以旧语言缓存绕过选项未就绪时的保存限制。
- **取舍**：继续用选项加载/错误分支替换整个弹窗表单虽实现简单，但新语言缓存未命中会销毁组件内部草稿；树区域独立呈现状态既保留输入，也维持既有授权与保存约束。

## Risks / Trade-offs

- **[Risk] 首次加载中文菜单/角色授权树仍在途时用户立即切换英文，若仅依赖 `invalidateQueries()` 会复用在途中文请求导致英文界面落入中文缓存** → **Mitigation**：`setLocale` 先同步更新 `localeBridge`，并将 `locale` 纳入语言敏感查询的 `queryKey`，由 TanStack Query 原生中止/隔离旧请求并立即发出新 `Accept-Language` 请求。
- **[Risk] 切换语言后 `refreshUser()` 失败保留旧菜单时，目录、面包屑和搜索祖先路径仍可能显示旧标题；盲目替换还会覆盖手工改名或扩大导航范围** → **Mitigation**：以 `menusLocale` 与 `isCustomTitle` 驱动整棵导航展示树，按 `code` 映射翻译内置目录/页面，所有标题消费者共用结果，保留后端树结构、空树与手工改名语义。
- **[Risk] 登录或恢复请求在途时切语言，进入已认证状态后没有新的语言变更事件，导致导航一直保留旧语言** → **Mitigation**：认证完成及首次已认证挂载同样比较载荷语言，失配时只发一轮校正请求；匹配时无冗余请求，失败标记防循环，会话/请求/语言守卫防迟到响应覆盖。
- **[Risk] 角色授权选项的新语言查询进入加载/错误分支而卸载表单，丢失已填字段与菜单/部门勾选** → **Mitigation**：保持表单实例稳定，授权树独立展示加载/失败/重试并禁用保存，完整保留草稿、字段状态与提交锁，测试覆盖新建和编辑弹窗。
- **[Risk] React Hook Form 替换 `zodResolver` 后，切换语言前已显示的旧语言校验错误不会自动刷新** → **Mitigation**：通过 `useRevalidateErrorsOnLocaleChange` 仅对 `formState.errors` 中 `type !== 'server'` 的已出错字段调用 `trigger(fields)`，兼顾即时切换、不误报未触碰字段、保留输入/`dirty` 状态及尊重提交锁。
- **[Risk] 菜单管理页用户在英文界面编辑菜单其他字段时，若表单误用 `display_title` 提交会导致数据库 `title` 被英文覆盖并永久失去内置菜单跟随切换能力** → **Mitigation**：`GET /api/v1/system/menus` 与 `GET /api/v1/system/roles/grant-options` 均明确分离 `title`（库中原值）与 `display_title`（只读展示值），菜单编辑表单始终以 `title` 为数据源与提交值，并在单元测试与前端测试双向验证该不变式。
- **[Risk] 历史前端与后端测试中大量断言硬编码中文 UI 文本或英文后端报错字符串** → **Mitigation**：前端测试环境默认初始化语言为 `zh-CN`（保持存量中文 UI 测试平滑兼容）；后端单元测试在默认配置 `zh_CN` 与显式 `Accept-Language: en-US` 下核对并同步更新既有断言，补充专项双语与常驻内存隔离测试。
- **[Risk] 遗漏部分散落的中文/英文硬编码文案导致界面或报错混语** → **Mitigation**：在 `tasks.md` 按目录逐模块清点改造范围（`common`、`app`、`modules/system`、`modules/ops`、后端全部 Service/Validator/Handler/Middleware），并在验收阶段通过正则扫描排查残留硬编码文案。

## Migration Plan

- **零数据库迁移**：不修改任何数据库表结构，无需执行 Phinx 迁移或数据回填。
- **平滑上线**：
  - 后端安装依赖更新（补显式 `symfony/translation`），未携带 `Accept-Language` 的旧客户端仍回退默认 `zh_CN`；
  - 既有 `ops_operation_log` 历史中文 `action_label` 由前端自动原样回退显示；
  - 如有回滚需要，直接代码回滚即可，无数据库或持久化数据结构兼容包袱。
