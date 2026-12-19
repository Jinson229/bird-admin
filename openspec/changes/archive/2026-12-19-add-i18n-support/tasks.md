# Tasks

## 1. 后端多语言共享基座与 HTTP/校验层接入

- [x] 1.1 在 `backend/composer.json` 显式补入 `symfony/translation` 直接依赖并验证 `composer validate --no-check-publish` 与自动加载正常
- [x] 1.2 在 `backend/app/common/i18n/` 实现 `RequestLocale`（基于 `Webman\Context` 请求级隔离、`Accept-Language` 权重解析与归一化、`Content-Language` 标签映射）与 `LocaleMiddleware`（挂载至 `backend/config/middleware.php` 的 `CorsMiddleware` 与 `AuthMiddleware` 之间），并编写 Pest 单元测试验证中英文解析、非法头回退与常驻内存连续请求零串味
- [x] 1.3 更新 `backend/app/common/http/middleware/CorsMiddleware.php` 允许请求头补充 `Accept-Language`、暴露响应头补充 `Content-Language`，并补充/更新 CORS Pest 测试验证预检与实际响应头
- [x] 1.4 在 `backend/app/common/i18n/Translator.php` 实现复用 `support\Translation::instance()` 的显式具名翻译入口（严禁静态单例 `setLocale()` 污染），在 `backend/resource/translations/{zh_CN,en}/` 补充 `common.php` 与 `validation.php`，并在 `ModuleRegistry` 启动期支持校验与聚合加载模块可选 `lang` 目录，编写 Pest 单元测试覆盖显式翻译、占位插值、回退链与无效 `lang` 目录启动 fail-fast 报错
- [x] 1.5 在 `backend/app/common/validation/` 实现按 locale 白名单（`zh_CN`/`en`）隔离只读工厂的 `LocalizedValidationFactory` 并接入 `BaseValidator` 与 `PaginationValidator`；将 `Handler.php`、`AuthMiddleware`、`PermissionMiddleware`、`DataScopeGuard` 与 `FallbackHandler` 错误消息接入 `Translator`，编写 Pest 测试验证同一常驻进程下中英文 401/403/404/405/422/500 与分页越界（`page_size > 100`/`< 1`/`page < 1`/非整数）响应消息互不污染

## 2. 后端 `system` 与 `ops` 模块多语言接入

- [x] 2.1 在 `backend/app/module/system/lang/{zh_CN,en}/` 创建 `messages.php`、`menus.php` 与 `validation.php` 并在 `system/module.php` 显式声明 `lang` 目录；改造 `AuthService`、`UserService`、`RoleService`、`DeptService`、`MenuService`、`RbacResolver`、`LoginRateLimiter`、`RedisSessionStore`、`RedisTokenAuthenticator` 及 `system` 全部 Validator 的错误提示与字段友好名，并让 `AuthService::login()` 按当前请求语言生成一次性 SSE 登录欢迎通知，补充 Pest 测试验证双语认证错误、422 明细与中英文 SSE 欢迎通知载荷
- [x] 2.2 在 `MenuService` 实现方案 A1 内置菜单动态标题解析（`resolveDisplayTitle` 与 `isCustomTitle`，对比库中 `title` 与 `module.php` 默认标题：未改名按请求语言返回译文且 `is_custom_title=false`，手工改名与自定义菜单保留原值且 `is_custom_title=true`），更新 `buildNavigationTree()` 返回译后 `title` 与 `is_custom_title`，更新 `listTree()`/`detail()` 及 `RoleService::listGrantOptions()`（复用同模块 `MenuService::resolveDisplayTitle()` 且严格保留不依赖 `system:menu:list` 的权限契约）保留原库 `title` 并输出只读 `display_title`（菜单树标题筛选同时匹配 `title` 与 `display_title`），编写 Pest 测试覆盖中英文导航树、`is_custom_title`、手工改名保留、`grant-options` 独立权限与双语 `display_title` 及编辑不覆写原库 `title`
- [x] 2.3 在 `backend/app/module/ops/lang/{zh_CN,en}/` 创建 `messages.php`、`menus.php` 与 `validation.php` 并在 `ops/module.php` 显式声明 `lang` 目录；将 `ops` Service/Validator 错误提示接入翻译，并将全站控制器 `#[AuditLog(...)]` 动作标识统一改为语义英文 key（如 `system.user.create`），更新并补充 Pest 测试与 Arch Test 验证双语审计查询响应、稳定 `action_label` 落库与零跨模块越界/零 `readonly`/零魔术方法铁律

## 3. 前端多语言共享基座、网络透传与壳层联动

- [x] 3.1 在 `frontend/package.json` 安装 `i18next` 与 `react-i18next`，验证 `pnpm install` 与 TypeScript 严格模式解析通过
- [x] 3.2 在 `frontend/src/common/i18n/` 实现类型定义、`localeBridge.ts`、`index.ts`（`localStorage` > `navigator.language` > `zh-CN` 检测与模块命名空间注册）、`I18nProvider.tsx`（在 `setLocale` 中先同步更新 `localeBridge`、持久化 `localStorage` 与同步 `<html lang>` 再调用 `i18n.changeLanguage`，并暴露 `useLocale()`）、`LanguageSwitcher.tsx`（基于 shadcn/ui `DropdownMenu` + `Button`）及 `common` 命名空间中英文语言包，编写 Vitest 单元测试验证语言优先级检测、持久化、非法存储值回退、`<html lang>` 同步与 `localeBridge` 同步优先更新顺序
- [x] 3.3 扩展 `frontend/src/common/module/{types,registry}.ts` 支持 `ModuleDefinition.locales`、`menuTitleKeys`（内置导航目录/页面 `code` -> 命名空间标题键）与路由/菜单/账号操作的 `titleKey`/`labelKey`，在 `src/modules/index.ts` 与 `AppProviders.tsx` 完成资源及只读映射装配；补充 Vitest 测试验证无路由目录可解析与重复 `code` 明确报错，运行 `pnpm lint` 确认 `src/common/*` 零反向导入 `src/modules/*`
- [x] 3.4 更新 `frontend/src/common/http/client.ts`（经 `localeBridge` 自动注入且允许覆盖 `Accept-Language`，在 `requestWithMeta` 返回规范化 `Content-Language` 与实际请求语言快照）及 `frontend/src/common/sse/client.ts`（建连注入语言）；更新认证 API、默认当前用户拉取器、登录结果类型与会话入口，显式将映射用户和 `menusLocale` 透传至登录/恢复/`refreshUser()`，在同一会话/请求守卫下原子写入并映射 `isCustomTitle`；补充 Vitest 测试验证 HTTP/SSE 语言、响应头缺失/无效回退请求快照、在途切语言及并发响应元数据不串用，兼容既有无元数据夹具
- [x] 3.5 新增 `frontend/src/common/forms/useRevalidateErrorsOnLocaleChange.ts`（仅对 `type !== 'server'` 的已有客户端出错字段调用 `trigger(fields)`，跳过首次挂载与提交锁定，保留输入/dirty/touched）；改造 `AdminLayout` 的顶栏语言入口与公共文案、`TabsBar.tsx`、`GlobalSearchDialog.tsx`、`StateViews.tsx`、`DataTablePagination.tsx`、`DateRangeFilter.tsx`（日历 locale、月份标题与快捷范围）、`Clearable*`、`SseNotificationCard.tsx`；编写 Vitest 测试验证公共组件双语、日期已选范围保留及精准错误重校验、不新增未出错字段错误、不覆盖服务端错误或提交锁
- [x] 3.6 在 `src/common/navigation/` 实现整棵认证导航展示树纯解析器：匹配/未知载荷语言优先后端标题，失配时保留手工改名、按 `menuTitleKeys` 翻译目录/页面，页面再尝试目标语言路由/菜单译文，缺失时回退原后端标题；让 `AdminLayout` 侧边栏/面包屑、`menuSearch.ts` 候选/祖先路径/`searchText`、`pageTitle.ts`、`TabsProvider.tsx` 与 `document.title` 共用结果；编写 Vitest 测试覆盖刷新在途/失败时无路由目录及页面双语一致、手工改名、未知/缺失键无原始键展示、当前语言刷新成功恢复后端优先、原载荷/树结构/授权保持、`menus: []`/未提供字段兼容与多标签纯标题及页面状态保留
- [x] 3.7 实现导航语言校正协调器：在首次已认证挂载、登录/恢复完成、账号/会话与语言变化时比较 `menusLocale`，匹配不额外刷新，失配按会话世代/令牌与目标语言的一轮标记去重调用 `refreshUser()`；保留在途/失败已尝试标记以避免重渲染/重挂载循环，显式重试或下一次语言/会话变化允许新一轮；结合既有会话/刷新序号与目标语言/轮次守卫隔离旧请求，网络/5xx 保留会话并非阻塞告警；编写 Vitest 测试覆盖登录与恢复在途切语言后补拉、匹配首次加载无冗余请求、失败无重试循环及显式重试、快速切语言/切账号的迟到成功/失败不覆盖用户/菜单语言/告警/标题，当前有效 401 按既有规则处理

## 4. 前端 `system` 与 `ops` 业务模块全量多语言改造

- [x] 4.1 创建 `frontend/src/modules/system/locales/{zh-CN,en-US}.ts` 与全部内置导航目录/页面的 `menuTitleKeys`，经 `system/index.ts` 显式导出；改造 `system/routes.tsx` 与 `system/types.ts`（静态 Zod schema 改为随 `t` 重建的工厂），将菜单树/详情查询键纳入 `locale` 且写操作失效保持前缀键；改造 `LoginPage`（右上角语言入口）、`ProfilePage`、`UsersPage`、`DeptsPage`、`MenusPage` 及其弹窗（展示优先 `display_title`，编辑始终绑定/提交原库 `title`，表单接入共享错误重校验 Hook）；编写 Vitest 测试验证全部导航 `code` 双语覆盖、登录页切语言、菜单首次请求在途切语言不污染新缓存、已有错误翻译且保留输入/dirty/touched/提交锁、菜单编辑不覆写原 `title` 与权限按钮显隐
- [x] 4.2 改造 `RolesPage` 与 `RoleFormDialog`，扩展 `RoleGrantMenuNode.display_title?: string`、授权查询键纳入 `locale` 且失效使用前缀键，树展示优先 `display_title ?? title`；将选项加载/错误/重试限定在授权树区域，同一新建/编辑表单保持稳定，详情不因语言重取且 key 不随 locale/选项状态/`dataUpdatedAt` 重建，不因暂时空选项 reset、覆盖默认值或裁剪菜单/部门 ID；保留字段值、数据范围、dirty/touched、字段错误与提交/关闭锁，当前语言选项加载/失败时禁止保存；编写 Vitest 测试分别验证新建/编辑角色填写字段并选择菜单与自定义部门后切语言，pending -> error -> retry -> success 全程草稿不丢失、树标题更新及保存恢复，并覆盖初始详情加载/错误、共享错误重校验、独立授权权限、节点可选资格与提交锁
- [x] 4.3 创建 `frontend/src/modules/ops/locales/{zh-CN,en-US}.ts`（含全部标准 `auditActions` 动作键及内置导航目录/页面中英文标题），经 `ops/index.ts` 显式导出 `locales` 与 `menuTitleKeys`；改造 `ops/routes.tsx`、`LoginLogsPage`、`OperationLogsPage`（标准英文 `action_label` 译文展示与历史中文原样回退）、`ServerMonitorPage` 与 `LogDetailDialog`，编写 Vitest 测试验证全部导航 `code` 双语覆盖、中英文日志筛选、日期选择器联动、操作动作键翻译与历史中文回退及请求竞态保护

## 5. 全链路静态检查与双端验收门禁

- [x] 5.1 对前后端源码执行中英文硬编码文案残留排查与双语手动/自动化回归，确认无明显漏译、无串语言、无残留调试语句
- [x] 5.2 执行 OpenSpec 严格校验：`openspec validate add-i18n-support --strict` 全部通过
- [x] 5.3 执行后端全量质量门禁：`cd backend && composer cs-fix && composer cs-check && composer analyse && composer test` 全部通过
- [x] 5.4 执行前端全量质量门禁：`cd frontend && pnpm typecheck && pnpm lint && pnpm test && pnpm build` 全部通过
