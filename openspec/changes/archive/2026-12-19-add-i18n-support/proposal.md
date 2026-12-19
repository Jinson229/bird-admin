# Proposal

## Why

当前 `bird-admin` 前后端存在明显的语言分裂：前端 UI、表单校验、日期组件与交互反馈全部硬编码简体中文，后端异常与系统提示大多硬编码英文，而动态菜单、审计动作标签与登录欢迎 SSE 通知又硬编码中文。为满足国际化管理后台开箱即用的体验，需要建立一套前后端贯通、常驻内存安全且符合既有模块化边界的多语言基础设施，默认提供简体中文与英文两种语言。

## What Changes

- **后端多语言基础设施（Layer 0 共享基座）**：
  - 在 `backend/app/common/i18n/` 新增请求级语言上下文 `RequestLocale`（基于 `Webman\Context` 隔离，严禁跨请求污染）、`LocaleMiddleware`（解析并归一化 `Accept-Language` 为 `zh_CN` / `en`，默认回退 `zh_CN`，挂载于 `CorsMiddleware` 与 `AuthMiddleware` 之间）及薄翻译器 `Translator`（复用 Webman 原生 `support\Translation`，每次翻译显式传 `$locale`）。
  - 在 `backend/config/middleware.php` 注册 `LocaleMiddleware`，在 `CorsMiddleware` 允许请求头中补放 `Accept-Language`，并将全局异常处理 `Handler`、认证/授权中间件与 `DataScopeGuard` 的错误消息统一迁入共享语言包。
  - 在 `BaseValidator` 中按 locale 维护独立只读 `Illuminate\Validation\Factory`（解决 `webman/validation` 单例缓存单一语言导致常驻内存串语言的问题），复用 `webman/validation` 内置 `zh_CN` / `en` 语言包并补齐各业务校验器的多语言字段属性与自定义校验提示。
  - 在 `ModuleRegistry` 启动期聚合发现并校验各模块可选 `lang/` 目录，将 `resource/translations/` 与各模块 `app/module/<mod>/lang/` 的语言文件一次性只读注册至翻译器（按 `common` / `<module>` domain 隔离）。
- **后端业务模块多语言接入（零数据库表结构变更）**：
  - `system` 模块：全部 Service / Validator / Enum 文案接入 `system` 语言包；`AuthService::login()` 派发的一次性登录欢迎 SSE 通知按当前请求语言生成；内置菜单采用方案 A1（不改 `sys_menu` 表结构），由后端作为单一数据源对比数据库 `title` 与 `module.php` 默认标题——未手工改名则按当前语言返回译文，手工改名或自定义菜单保留原值；导航树（`/auth/login`、`/auth/me`）直接返回译后 `title` 并附带只读布尔字段 `is_custom_title`，菜单管理树/详情接口（`GET /api/v1/system/menus`、`GET /api/v1/system/menus/{id}`）与角色授权菜单选项接口（`GET /api/v1/system/roles/grant-options`，保持不依赖 `system:menu:list`）保留库中原值 `title`（防止编辑保存覆盖原值）并新增只读 `display_title` 供列表与角色授权树展示。
  - `ops` 模块：全部 Service / Validator 错误提示接入 `ops` 语言包；全站控制器 `#[AuditLog(...)]` 动作标识改为稳定英文 key（如 `system.user.create`），前端按 `ops` 语言包渲染并对数据库既有历史中文记录原样回退显示。
- **前端多语言基础设施与全量页面改造**：
  - 引入 `i18next` 与 `react-i18next`，在 `frontend/src/common/i18n/` 提供初始化配置、语言检测（`localStorage` > `navigator.language` > 默认 `zh-CN`）、`I18nProvider`（同步 `<html lang>` 并优先同步更新 `localeBridge`）、`useLocale()` 与可复用 `LanguageSwitcher` 组件（挂载于后台顶栏右侧与登录页右上角）。
  - 扩展 `ModuleDefinition` 显式支持 `locales` 资源包、路由/菜单/账号操作的 `titleKey`/`labelKey` 及内置导航目录/页面的 `code` -> 命名空间标题键映射，在统一模块装配层注册模块命名空间（`common` / `system` / `ops`），严格守住 `src/common/*` 不反引 `src/modules/*` 的边界。
  - `httpClient` 与 `SseClient` 自动注入 `Accept-Language` 请求头，认证调用显式透传本次响应的 `Content-Language` 与请求语言快照；语言敏感服务端查询（如菜单树、角色授权选项）将 `locale` 纳入查询键以隔离在途旧语言请求。切换语言时，侧边栏、面包屑、全局菜单搜索及其祖先路径、多标签与纯页面 `document.title` 共用整棵后端导航树的标题解析；载荷语言失配时按 `code` 翻译内置目录与页面，保留手工改名、树结构及授权边界。
  - 已认证切语言及登录/会话恢复完成、账号切换时，比较动态菜单所属语言与当前语言，失配才触发一次去重的 `refreshUser()`；网络/5xx 失败保留会话、非阻塞告警且不自动循环重试，迟到响应不得覆盖当前会话或语言。
  - 全量改造后台壳层、公共组件（`StateViews`、`DataTablePagination`、`DateRangeFilter`、`Clearable*`、`dateTime.ts`、SSE 通知卡片）、`system` 与 `ops` 模块全部页面/弹窗、角色授权树展示，以及 Zod 表单校验工厂函数与已有客户端错误语言切换重校验机制；角色表单在切语言、授权选项加载/失败/重试期间保留同一编辑实例与全部草稿，选项未就绪时阻止保存。

## Capabilities

### New Capabilities
- `backend/i18n`: 后端请求级语言解析与隔离（`RequestLocale` / `LocaleMiddleware`）、启动期模块语言包聚合、复用 `support\Translation` 的显式翻译入口及按 locale 隔离的多语言参数校验机制。
- `frontend/i18n`: 前端 `i18next`/`react-i18next` 多语言基座、语言偏好检测与持久化、模块化命名空间装配、语言切换交互组件、日期与表单校验本地化及切语言实时联动机制。

### Modified Capabilities
- `backend/http-contract`: 跨域允许头补放 `Accept-Language`、中间件链新增 `LocaleMiddleware`（位于认证前）、全局异常与基座错误消息按请求语言返回，且 `#[AuditLog]` 动作标识支持稳定英文 key。
- `backend/module-runtime`: `ModuleRegistry` 启动期支持发现与校验模块 `lang/` 语言目录并暴露给翻译器只读装配。
- `system/menu-management`: 内置菜单支持方案 A1 按 `code` 动态翻译回退（未改名按请求语言输出，手工改名/自定义保留原值），导航接口输出译后 `title` 与只读 `is_custom_title`，菜单管理查询保留 `title` 原值并补充只读 `display_title`。
- `system/role-management`: 角色授权菜单最小选项接口 `GET /api/v1/system/roles/grant-options` 复用方案 A1 标题解析（保留 `title` 原值并新增只读 `display_title`，不依赖 `system:menu:list`），前端角色授权树随语言切换重新拉取，期间保留表单草稿、菜单/部门勾选与提交锁，选项未就绪时禁止保存。
- `system/auth-session`: 认证/会话错误及校验消息按请求语言返回，登录成功登记的一次性 SSE 欢迎通知按当前登录请求语言生成。
- `ops/audit-logs`: `ops` 日志查询错误/校验文案多语言化，操作日志前端按语言包翻译标准英文 `action_label` key 并兼容历史中文值原样回退显示。
- `frontend/admin-shell`: `ModuleDefinition` 扩展多语言资源与导航标题映射、HTTP/SSE 客户端透传请求及响应语言、顶栏与登录页提供语言切换入口；整棵导航树统一解析目录与页面标题，切语言及认证完成后按载荷语言校正导航，保留会话并隔离请求竞态。

## Impact

- **后端受影响范围与模块边界**：
  - 新增共享基座目录 `backend/app/common/i18n/` 与 `backend/resource/translations/{zh_CN,en}/`；修改 `backend/app/common/http/middleware/CorsMiddleware.php`、`backend/app/common/exception/Handler.php`、`backend/app/common/validation/BaseValidator.php`、`backend/app/common/module/ModuleRegistry.php`、`backend/config/middleware.php`、`backend/config/translation.php`。
  - 涉及业务模块：`system`（`lang/{zh_CN,en}/`、`MenuService`、`AuthService`、其余 Service/Validator/Controller）与 `ops`（`lang/{zh_CN,en}/`、Service/Validator）。
  - **跨模块依赖边界**：不新增或修改任何模块间 `requires` 依赖、对外 `api/` 门面或 `event/` 契约；所有模块仍仅单向依赖 `common`（`ops` 维持既有 `requires: ['system']`）。
  - **依赖变更**：`backend/composer.json` 显式补入 `symfony/translation` 直接依赖（当前仅间接存在于 `vendor/`）。
- **前端受影响范围与模块边界**：
  - 新增共享基座目录 `frontend/src/common/i18n/`、表单已有错误的重校验 Hook 与导航展示树解析器；修改 `src/common/http/client.ts`、`src/common/sse/client.ts`、`src/common/auth/AuthProvider.tsx`、`src/common/module/{types,registry}.ts`、`src/common/navigation/*`、`src/common/search/*`、`src/common/components/*`、`src/app/{layouts/AdminLayout,providers/AppProviders,router}.tsx`、`src/modules/{index,system/*,ops/*}`，包括认证 API 语言元数据透传与角色弹窗生命周期调整。
  - **跨模块依赖边界**：严格维持单向边界，`src/common/i18n/` 不导入任何业务模块；各业务模块语言包经 `ModuleDefinition.locales` 显式导出，由装配层统一注册。
  - **依赖变更**：`frontend/package.json` 新增 `i18next` 与 `react-i18next`。
- **数据库、公共契约与权限鉴权影响**：
  - **数据库迁移**：无数据库迁移、无表结构变更（`sys_menu`、`sys_user`、`ops_operation_log` 均保持原表结构）。
  - **公共响应/分页契约**：保持 `{ code, msg, data }`、422 `errors`、响应头 `X-Request-Id` 与分页 `{ items, total, page, page_size }` 结构不变；新增请求头 `Accept-Language` 与响应头 `Content-Language`；`GET /api/v1/system/menus`、`GET /api/v1/system/menus/{id}` 与 `GET /api/v1/system/roles/grant-options` 节点新增只读字段 `display_title`，认证导航菜单树（`/api/v1/auth/login`、`/api/v1/auth/me` 的 `user.menus`）节点新增只读布尔字段 `is_custom_title`（均为向后兼容增量字段）。
  - **权限码与路由鉴权**：无新增/修改权限码，无公开路由或鉴权规则放宽。
