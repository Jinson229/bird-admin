<?php

declare(strict_types=1);

namespace app\common\module;

use app\common\audit\AuditLog;
use app\common\event\EventBus;
use BackedEnum;
use InvalidArgumentException;
use ReflectionClass;
use support\Container;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command as SymfonyCommand;
use Webman\Route;

/**
 * 后端模块注册表：负责加载 app/module/<module>/module.php、执行分层与 DAG 无环拓扑排序、
 * 校验模块名/权限码/路由/监听器/CLI 命令/菜单树声明的完整性与交叉一致性，
 * 并按拓扑序装配 EventBus、显式路由、模块命令与只读菜单/权限元数据。
 *
 * @phpstan-type ModuleMenuManifest array{
 *     code: string,
 *     parent_code: string|null,
 *     type: 1|2|3,
 *     title: string,
 *     icon: string|null,
 *     route_path: string|null,
 *     permission_code: string|null,
 *     sort: int,
 *     visible: bool,
 *     module: string
 * }
 * @phpstan-type ModuleManifest array{
 *     name: string,
 *     layer: 'core'|'business',
 *     requires: list<string>,
 *     routes: string|null,
 *     migrations: string|null,
 *     seeds: string|null,
 *     lang: string|null,
 *     permissions: list<string>,
 *     listeners: array<class-string, list<array{0: class-string, 1: string}>>,
 *     commands: list<class-string>,
 *     menus: list<ModuleMenuManifest>,
 *     allow_same_layer_requires: list<string>,
 *     source: string
 * }
 */
final class ModuleRegistry
{
    public const string LAYER_CORE = 'core';

    public const string LAYER_BUSINESS = 'business';

    public const int MENU_TYPE_DIRECTORY = 1;

    public const int MENU_TYPE_MENU = 2;

    public const int MENU_TYPE_BUTTON = 3;

    /** 前后端共享的白名单 Lucide 图标名称（与 frontend/src/common/module/iconMap.ts 一致）。 */
    public const array MENU_ICON_WHITELIST = [
        'LayoutDashboard',
        'Settings',
        'Users',
        'Building2',
        'Menu',
        'Shield',
        'FolderKanban',
        'FileText',
        'KeyRound',
        'Lock',
        'Layers',
        'Database',
        'Activity',
        'Bell',
        'ClipboardList',
        'SlidersHorizontal',
    ];

    private const string NAME_PATTERN = '/^[a-z][a-z0-9_-]*$/';

    private const string PERMISSION_PATTERN = '/^[a-z0-9_-]+:[a-z0-9_-]+:[a-z0-9_-]+$/';

    private const string MENU_CODE_PATTERN = '/^[a-z0-9._-]{2,64}$/';

    /** @var array<string, ModuleManifest> */
    private array $modules = [];

    /** @var list<string> */
    private array $orderedNames = [];

    /** @var array<string, string> permission => moduleName */
    private array $permissionOwners = [];

    /** @var array<string, string> commandName => moduleName */
    private array $commandOwners = [];

    /** @var list<ModuleMenuManifest> 按模块拓扑序与菜单父子拓扑序排列的只读菜单清单 */
    private array $orderedMenus = [];

    /** @var array<string, ModuleMenuManifest> 按 code 索引的只读菜单清单（供方案 A1 标题比对） */
    private array $menusByCode = [];

    /** @var array<string, AuditLog|null> 启动期预解析的 Controller::action => #[AuditLog] 只读映射 */
    private array $auditLogMap = [];

    private bool $booted = false;

    public static function instance(): self
    {
        $resolved = Container::get(self::class);
        if ($resolved instanceof self) {
            return $resolved;
        }

        return new self();
    }

    public function loadFromDirectory(string $modulesRoot): void
    {
        $rawManifests = [];
        if (is_dir($modulesRoot)) {
            $entries = scandir($modulesRoot);
            if (is_array($entries)) {
                sort($entries);
                foreach ($entries as $entry) {
                    if ($entry === '.' || $entry === '..') {
                        continue;
                    }
                    $manifestPath = $modulesRoot . DIRECTORY_SEPARATOR . $entry . DIRECTORY_SEPARATOR . 'module.php';
                    if (!is_file($manifestPath)) {
                        continue;
                    }
                    $loaded = require $manifestPath;
                    if (!is_array($loaded)) {
                        throw new ModuleConfigException(sprintf('Module manifest %s must return an array.', $manifestPath));
                    }
                    $rawManifests[] = ['source' => $manifestPath, 'manifest' => $loaded];
                }
            }
        }

        $this->loadRawManifests($rawManifests);
    }

    /**
     * @param list<array{source: string, manifest: array<string, mixed>}> $rawManifests
     */
    public function loadRawManifests(array $rawManifests): void
    {
        $this->modules = [];
        $this->orderedNames = [];
        $this->permissionOwners = [];
        $this->commandOwners = [];
        $this->orderedMenus = [];
        $this->menusByCode = [];
        $this->auditLogMap = [];
        $this->booted = false;

        foreach ($rawManifests as $item) {
            $parsed = $this->parseManifest($item['manifest'], $item['source']);
            $name = $parsed['name'];

            if (isset($this->modules[$name])) {
                throw new ModuleConfigException(sprintf(
                    'Duplicate module name "%s" declared in %s and %s.',
                    $name,
                    $this->modules[$name]['source'],
                    $parsed['source']
                ));
            }

            foreach ($parsed['permissions'] as $permission) {
                if (isset($this->permissionOwners[$permission])) {
                    throw new ModuleConfigException(sprintf(
                        'Duplicate permission code "%s" declared by modules "%s" and "%s".',
                        $permission,
                        $this->permissionOwners[$permission],
                        $name
                    ));
                }
                $this->permissionOwners[$permission] = $name;
            }

            $this->modules[$name] = $parsed;
        }

        $this->validateDependenciesAndSort();
        $this->validateListeners();
        $this->validateCommands();
        $this->validateMenus();
        $this->booted = true;
    }

    public function isBooted(): bool
    {
        return $this->booted;
    }

    /**
     * @return list<ModuleManifest>
     */
    public function orderedModules(): array
    {
        $result = [];
        foreach ($this->orderedNames as $name) {
            $result[] = $this->modules[$name];
        }

        return $result;
    }

    /**
     * @return ModuleManifest|null
     */
    public function get(string $name): ?array
    {
        return $this->modules[$name] ?? null;
    }

    /**
     * @return array<string, string>
     */
    public function permissions(): array
    {
        return $this->permissionOwners;
    }

    /**
     * 校验给定权限码是否已在任一已加载模块的 module.php 中显式声明。
     */
    public function hasPermissionCode(string $code): bool
    {
        return isset($this->permissionOwners[$code]);
    }

    /**
     * 按模块拓扑顺序返回全部已注册权限码选项（供菜单权限下拉接口消费）。
     *
     * @return list<array{code: string, module: string}>
     */
    public function permissionOptions(): array
    {
        $options = [];
        foreach ($this->orderedModules() as $module) {
            foreach ($module['permissions'] as $permission) {
                $options[] = [
                    'code' => $permission,
                    'module' => $module['name'],
                ];
            }
        }

        return $options;
    }

    /**
     * 按模块拓扑与父子拓扑顺序返回全部模块显式声明的菜单清单（供 system:sync-menus 自动同步）。
     *
     * @return list<ModuleMenuManifest>
     */
    public function menus(): array
    {
        return $this->orderedMenus;
    }

    /**
     * 按菜单稳定键 code 查找模块清单中的内置菜单定义（未声明时返回 null）。
     *
     * @return ModuleMenuManifest|null
     */
    public function findMenuManifestByCode(string $code): ?array
    {
        return $this->menusByCode[$code] ?? null;
    }

    /**
     * 按模块拓扑顺序返回全部已声明的多语言目录映射（moduleName => langDir）。
     *
     * @return array<string, string>
     */
    public function langDirectories(): array
    {
        $dirs = [];
        foreach ($this->orderedModules() as $module) {
            if ($module['lang'] !== null) {
                $dirs[$module['name']] = $module['lang'];
            }
        }

        return $dirs;
    }

    /**
     * 按模块拓扑顺序返回全部已校验的模块 CLI 命令类名，供 backend/webman 自动注册。
     *
     * @return list<class-string>
     */
    public function commands(): array
    {
        $all = [];
        foreach ($this->orderedModules() as $module) {
            foreach ($module['commands'] as $commandClass) {
                $all[] = $commandClass;
            }
        }

        return $all;
    }

    public function assembleEventBus(EventBus $bus): void
    {
        /** @var array<class-string, list<array{0: class-string, 1: string}>> $merged */
        $merged = [];
        foreach ($this->orderedModules() as $module) {
            foreach ($module['listeners'] as $eventClass => $entries) {
                foreach ($entries as $entry) {
                    $merged[$eventClass][] = $entry;
                }
            }
        }

        $bus->boot($merged);
    }

    /**
     * 校验站内相对路由路径是否合法（单 `/` 开头，不含 `//`、反斜杠 `\`、空白与 `..`，长度 1..128）。
     */
    public static function isValidRelativeRoutePath(string $path): bool
    {
        if ($path === '' || strlen($path) > 128) {
            return false;
        }
        if ($path[0] !== '/' || str_starts_with($path, '//') || str_contains($path, '\\')) {
            return false;
        }
        if (str_contains($path, '..') || preg_match('/\s/', $path) === 1) {
            return false;
        }

        return true;
    }

    /**
     * 校验图标名是否位于共享白名单中。
     */
    public static function isAllowedMenuIcon(string $icon): bool
    {
        return in_array($icon, self::MENU_ICON_WHITELIST, true);
    }

    /**
     * 校验权限码格式是否符合 `<module>:<resource>:<action>`。
     */
    public static function isValidPermissionFormat(string $permission): bool
    {
        return preg_match(self::PERMISSION_PATTERN, $permission) === 1;
    }

    /**
     * 校验菜单稳定键 `code` 是否符合 `^[a-z0-9._-]{2,64}$`。
     */
    public static function isValidMenuCode(string $code): bool
    {
        return preg_match(self::MENU_CODE_PATTERN, $code) === 1;
    }

    /**
     * 校验单个父子类型组合是否满足严格 3x3 嵌套矩阵：
     * - DIRECTORY(1): 允许 parent=null 或 DIRECTORY(1)
     * - MENU(2):      允许 parent=null 或 DIRECTORY(1)
     * - BUTTON(3):    仅允许 parent=MENU(2)
     */
    public static function isValidMenuParentChildTypes(?int $parentType, int $childType): bool
    {
        return match ($childType) {
            self::MENU_TYPE_DIRECTORY, self::MENU_TYPE_MENU => $parentType === null || $parentType === self::MENU_TYPE_DIRECTORY,
            self::MENU_TYPE_BUTTON => $parentType === self::MENU_TYPE_MENU,
            default => false,
        };
    }

    /**
     * 按模块拓扑顺序收集全部已声明的模块 Phinx 迁移目录以保证目录列表确定性（供 phinx.php 多目录装配使用；
     * 实际迁移执行顺序由 Phinx 的 version_order => 'creation' 时间戳决定，而非模块拓扑序）。
     *
     * @return list<string>
     */
    public function migrationPaths(): array
    {
        $paths = [];
        foreach ($this->orderedModules() as $module) {
            if ($module['migrations'] !== null) {
                $paths[] = $module['migrations'];
            }
        }

        return $paths;
    }

    /**
     * 按模块拓扑顺序汇总全部已声明的模块 Phinx 数据填充目录。
     *
     * @return list<string>
     */
    public function seedPaths(): array
    {
        $paths = [];
        foreach ($this->orderedModules() as $module) {
            if ($module['seeds'] !== null) {
                $paths[] = $module['seeds'];
            }
        }

        return $paths;
    }

    /**
     * 获取指定模块的迁移目录；未知模块抛出 ModuleConfigException，未声明返回 null。
     */
    public function moduleMigrationPath(string $moduleName): ?string
    {
        return $this->requireModule($moduleName)['migrations'];
    }

    /**
     * 获取指定模块的数据填充目录；未知模块抛出 ModuleConfigException，未声明返回 null。
     */
    public function moduleSeedPath(string $moduleName): ?string
    {
        return $this->requireModule($moduleName)['seeds'];
    }

    /**
     * 获取指定模块所在目录（module.php 所在目录）；未知模块抛出 ModuleConfigException。
     */
    public function moduleDirectory(string $moduleName): string
    {
        return dirname($this->requireModule($moduleName)['source']);
    }

    /**
     * @return ModuleManifest
     */
    private function requireModule(string $moduleName): array
    {
        if (!isset($this->modules[$moduleName])) {
            throw new ModuleConfigException(sprintf('Unknown module "%s".', $moduleName));
        }

        return $this->modules[$moduleName];
    }

    /**
     * O(1) 查询启动期预解析的控制器方法 #[AuditLog] 注解元数据，零请求期重复反射。
     */
    public function auditLogFor(string $controllerClass, string $actionMethod): ?AuditLog
    {
        $key = $controllerClass . '::' . $actionMethod;

        return $this->auditLogMap[$key] ?? null;
    }

    /**
     * 对当前 Webman Route 表中已注册的全部路由回调一次性预解析 #[AuditLog] 注解（幂等）。
     */
    public function preloadRegisteredRoutesAuditLogs(): void
    {
        foreach (Route::getRoutes() as $existingRoute) {
            $this->preloadAuditLogForCallback($existingRoute->getCallback());
        }
    }

    /**
     * 判断给定控制器方法是否已在启动期完成 #[AuditLog] 预解析（用于区分“已预解析确认无注解”与“测试直调未预解析”）。
     */
    public function hasPreloadedAuditLog(string $controllerClass, string $actionMethod): bool
    {
        return array_key_exists($controllerClass . '::' . $actionMethod, $this->auditLogMap);
    }

    /**
     * 按模块拓扑顺序注册全部显式路由，同时校验重复路由、路由权限码归属本模块并预解析 #[AuditLog] 注解。
     *
     * @param (callable(string): list<array{method: string, path: string, permission?: string|null}>)|null $routeInspector
     */
    public function registerRoutes(?callable $routeInspector = null): void
    {
        /** @var array<string, string> $seen method+path => owner */
        $seen = [];

        if ($routeInspector === null) {
            foreach (Route::getRoutes() as $existingRoute) {
                $path = self::normalizeRoutePath($existingRoute->getPath());
                foreach ($existingRoute->getMethods() as $method) {
                    $key = strtoupper((string) $method) . ' ' . $path;
                    $seen[$key] = 'base';
                }
                $this->preloadAuditLogForCallback($existingRoute->getCallback());
            }
        }

        foreach ($this->orderedModules() as $module) {
            $routesFile = $module['routes'];
            if ($routesFile === null) {
                continue;
            }

            if ($routeInspector !== null) {
                $registered = $routeInspector($routesFile);
                foreach ($registered as $entry) {
                    $key = strtoupper($entry['method']) . ' ' . self::normalizeRoutePath($entry['path']);
                    if (isset($seen[$key])) {
                        throw new ModuleConfigException(sprintf(
                            'Duplicate route "%s" registered by module "%s" (already owned by "%s").',
                            $key,
                            $module['name'],
                            $seen[$key]
                        ));
                    }
                    $this->assertRoutePermissionOwnedByModule($module['name'], $key, $entry['permission'] ?? null);
                    $seen[$key] = $module['name'];
                }
                continue;
            }

            $beforeCount = count(Route::getRoutes());
            require $routesFile;
            $allRoutes = Route::getRoutes();

            for ($i = $beforeCount; $i < count($allRoutes); $i++) {
                $route = $allRoutes[$i];
                $path = self::normalizeRoutePath($route->getPath());
                $routePermission = $route->param('permission');
                $permissionString = is_string($routePermission) && trim($routePermission) !== ''
                    ? trim($routePermission)
                    : null;

                foreach ($route->getMethods() as $method) {
                    $key = strtoupper((string) $method) . ' ' . $path;
                    if (isset($seen[$key])) {
                        throw new ModuleConfigException(sprintf(
                            'Duplicate route "%s" registered by module "%s" (already owned by "%s").',
                            $key,
                            $module['name'],
                            $seen[$key]
                        ));
                    }
                    $this->assertRoutePermissionOwnedByModule($module['name'], $key, $permissionString);
                    $seen[$key] = $module['name'];
                }
                $this->preloadAuditLogForCallback($route->getCallback());
            }
        }
    }

    /**
     * 在启动期对 [Controller::class, 'method'] 路由回调一次性反射读取 #[AuditLog] 并冻结缓存。
     */
    private function preloadAuditLogForCallback(mixed $callback): void
    {
        if (!is_array($callback) || count($callback) !== 2 || !is_string($callback[0]) || !is_string($callback[1])) {
            return;
        }

        $key = $callback[0] . '::' . $callback[1];
        if (array_key_exists($key, $this->auditLogMap)) {
            return;
        }

        $this->auditLogMap[$key] = AuditLog::resolveFromReflection($callback[0], $callback[1]);
    }

    /**
     * 校验路由挂载的 permission 必须已在当前模块自身的 permissions 清单中声明，防止 routes.php 与 module.php 脱节。
     */
    private function assertRoutePermissionOwnedByModule(string $moduleName, string $routeKey, ?string $permission): void
    {
        if ($permission === null || $permission === '') {
            return;
        }

        $owner = $this->permissionOwners[$permission] ?? null;
        if ($owner !== $moduleName) {
            throw new ModuleConfigException(sprintf(
                'Route "%s" in module "%s" references permission "%s" which is not declared in module "%s" permissions.',
                $routeKey,
                $moduleName,
                $permission,
                $moduleName
            ));
        }
    }

    /**
     * @param array<string, mixed> $raw
     * @return ModuleManifest
     */
    private function parseManifest(array $raw, string $source): array
    {
        $name = $raw['name'] ?? null;
        if (!is_string($name) || preg_match(self::NAME_PATTERN, $name) !== 1) {
            throw new ModuleConfigException(sprintf('Invalid module name in %s.', $source));
        }

        $layer = $raw['layer'] ?? null;
        if ($layer !== self::LAYER_CORE && $layer !== self::LAYER_BUSINESS) {
            throw new ModuleConfigException(sprintf('Invalid module layer "%s" in %s (expected core or business).', (string) $layer, $source));
        }

        $requires = $this->parseStringList($raw['requires'] ?? [], 'requires', $source);
        $allowSameLayer = $this->parseStringList($raw['allow_same_layer_requires'] ?? [], 'allow_same_layer_requires', $source);

        $routes = $raw['routes'] ?? null;
        if ($routes !== null) {
            if (!is_string($routes) || $routes === '' || !is_file($routes)) {
                throw new ModuleConfigException(sprintf('Invalid or missing routes file in %s.', $source));
            }
        }

        $migrations = $raw['migrations'] ?? null;
        if ($migrations !== null) {
            if (!is_string($migrations) || $migrations === '' || !is_dir($migrations)) {
                throw new ModuleConfigException(sprintf('Invalid or missing migrations directory in %s.', $source));
            }
        }

        $seeds = $raw['seeds'] ?? null;
        if ($seeds !== null) {
            if (!is_string($seeds) || $seeds === '' || !is_dir($seeds)) {
                throw new ModuleConfigException(sprintf('Invalid or missing seeds directory in %s.', $source));
            }
        }

        $lang = $raw['lang'] ?? null;
        if ($lang !== null) {
            if (!is_string($lang) || $lang === '' || !is_dir($lang)) {
                throw new ModuleConfigException(sprintf(
                    'Invalid or missing lang directory "%s" in module "%s" (%s).',
                    is_scalar($lang) ? (string) $lang : gettype($lang),
                    $name,
                    $source
                ));
            }
        }

        $permissions = $this->parseStringList($raw['permissions'] ?? [], 'permissions', $source);
        foreach ($permissions as $permission) {
            if (!self::isValidPermissionFormat($permission)) {
                throw new ModuleConfigException(sprintf(
                    'Invalid permission code "%s" in %s (expected <module>:<resource>:<action>).',
                    $permission,
                    $source
                ));
            }
        }

        /** @var array<class-string, list<array{0: class-string, 1: string}>> $listeners */
        $listeners = [];
        $rawListeners = $raw['listeners'] ?? [];
        if (!is_array($rawListeners)) {
            throw new ModuleConfigException(sprintf('Field "listeners" must be an array in %s.', $source));
        }
        foreach ($rawListeners as $eventClass => $entries) {
            if (!is_string($eventClass) || $eventClass === '' || !is_array($entries)) {
                throw new ModuleConfigException(sprintf('Invalid listeners mapping in %s.', $source));
            }
            foreach ($entries as $entry) {
                if (!is_array($entry) || count($entry) !== 2 || !is_string($entry[0]) || !is_string($entry[1])) {
                    throw new ModuleConfigException(sprintf(
                        'Each listener entry for "%s" in %s must be [Class::class, "method"].',
                        $eventClass,
                        $source
                    ));
                }
                /** @var class-string $typedEvent */
                $typedEvent = $eventClass;
                /** @var class-string $typedListener */
                $typedListener = $entry[0];
                $listeners[$typedEvent][] = [$typedListener, $entry[1]];
            }
        }

        $rawCommands = $this->parseStringList($raw['commands'] ?? [], 'commands', $source);
        /** @var list<class-string> $commands */
        $commands = [];
        foreach (array_values(array_unique($rawCommands)) as $commandClass) {
            /** @var class-string $typedCommand */
            $typedCommand = $commandClass;
            $commands[] = $typedCommand;
        }

        $menus = $this->parseMenus($raw['menus'] ?? [], $name, $source);

        return [
            'name' => $name,
            'layer' => $layer,
            'requires' => array_values(array_unique($requires)),
            'routes' => $routes,
            'migrations' => $migrations,
            'seeds' => $seeds,
            'lang' => $lang,
            'permissions' => $permissions,
            'listeners' => $listeners,
            'commands' => $commands,
            'menus' => $menus,
            'allow_same_layer_requires' => array_values(array_unique($allowSameLayer)),
            'source' => $source,
        ];
    }

    /**
     * 解析并校验单个模块清单中的可选 menus 字段语法与单节点字段约束。
     *
     * @return list<ModuleMenuManifest>
     */
    private function parseMenus(mixed $rawMenus, string $moduleName, string $source): array
    {
        if (!is_array($rawMenus)) {
            throw new ModuleConfigException(sprintf('Field "menus" must be a list of menu definitions in %s.', $source));
        }

        $parsed = [];
        foreach ($rawMenus as $index => $entry) {
            if (!is_array($entry)) {
                throw new ModuleConfigException(sprintf('Menu entry #%d in %s must be an array.', $index, $source));
            }

            $code = $entry['code'] ?? null;
            if (!is_string($code) || !self::isValidMenuCode($code)) {
                throw new ModuleConfigException(sprintf(
                    'Invalid menu code "%s" in module "%s" (%s).',
                    is_scalar($code) ? (string) $code : gettype($code),
                    $moduleName,
                    $source
                ));
            }

            $rawParent = $entry['parent_code'] ?? null;
            if ($rawParent !== null && (!is_string($rawParent) || !self::isValidMenuCode($rawParent))) {
                throw new ModuleConfigException(sprintf(
                    'Invalid parent_code on menu "%s" in module "%s" (%s).',
                    $code,
                    $moduleName,
                    $source
                ));
            }

            $rawType = $entry['type'] ?? null;
            if ($rawType instanceof BackedEnum && is_int($rawType->value)) {
                $rawType = $rawType->value;
            }
            if ($rawType !== self::MENU_TYPE_DIRECTORY && $rawType !== self::MENU_TYPE_MENU && $rawType !== self::MENU_TYPE_BUTTON) {
                throw new ModuleConfigException(sprintf(
                    'Invalid menu type on "%s" in module "%s" (expected 1, 2, or 3).',
                    $code,
                    $moduleName
                ));
            }

            $title = $entry['title'] ?? null;
            if (!is_string($title) || trim($title) === '' || mb_strlen(trim($title)) > 64) {
                throw new ModuleConfigException(sprintf(
                    'Invalid menu title on "%s" in module "%s" (1..64 characters required).',
                    $code,
                    $moduleName
                ));
            }
            $title = trim($title);

            $icon = $entry['icon'] ?? null;
            if ($icon !== null) {
                if (!is_string($icon) || $icon === '' || !self::isAllowedMenuIcon($icon)) {
                    throw new ModuleConfigException(sprintf(
                        'Invalid or disallowed icon "%s" on menu "%s" in module "%s".',
                        is_scalar($icon) ? (string) $icon : gettype($icon),
                        $code,
                        $moduleName
                    ));
                }
                if ($rawType === self::MENU_TYPE_BUTTON) {
                    throw new ModuleConfigException(sprintf(
                        'Button menu "%s" in module "%s" must not declare an icon.',
                        $code,
                        $moduleName
                    ));
                }
            }

            $routePath = $entry['route_path'] ?? null;
            if ($rawType === self::MENU_TYPE_MENU) {
                if (!is_string($routePath) || !self::isValidRelativeRoutePath($routePath)) {
                    throw new ModuleConfigException(sprintf(
                        'Page menu "%s" in module "%s" requires a valid relative route_path starting with "/".',
                        $code,
                        $moduleName
                    ));
                }
            } elseif ($routePath !== null) {
                throw new ModuleConfigException(sprintf(
                    'Menu "%s" (type=%d) in module "%s" must have null route_path.',
                    $code,
                    $rawType,
                    $moduleName
                ));
            }

            $permissionCode = $entry['permission_code'] ?? null;
            if ($rawType === self::MENU_TYPE_DIRECTORY) {
                if ($permissionCode !== null) {
                    throw new ModuleConfigException(sprintf(
                        'Directory menu "%s" in module "%s" must not declare permission_code.',
                        $code,
                        $moduleName
                    ));
                }
            } elseif ($rawType === self::MENU_TYPE_BUTTON) {
                if (!is_string($permissionCode) || !self::isValidPermissionFormat($permissionCode)) {
                    throw new ModuleConfigException(sprintf(
                        'Button menu "%s" in module "%s" requires a valid permission_code.',
                        $code,
                        $moduleName
                    ));
                }
            } elseif ($permissionCode !== null) {
                if (!is_string($permissionCode) || !self::isValidPermissionFormat($permissionCode)) {
                    throw new ModuleConfigException(sprintf(
                        'Page menu "%s" in module "%s" has invalid permission_code format.',
                        $code,
                        $moduleName
                    ));
                }
            }

            $sort = $entry['sort'] ?? 0;
            if (!is_int($sort) || $sort < 0 || $sort > 99999) {
                throw new ModuleConfigException(sprintf(
                    'Invalid sort value on menu "%s" in module "%s" (expected integer 0..99999).',
                    $code,
                    $moduleName
                ));
            }

            $rawVisible = $entry['visible'] ?? true;
            if (!is_bool($rawVisible)) {
                throw new ModuleConfigException(sprintf(
                    'Field "visible" on menu "%s" in module "%s" must be a boolean.',
                    $code,
                    $moduleName
                ));
            }
            $visible = $rawType === self::MENU_TYPE_BUTTON ? false : $rawVisible;

            $parsed[] = [
                'code' => $code,
                'parent_code' => $rawParent,
                'type' => $rawType,
                'title' => $title,
                'icon' => $icon,
                'route_path' => $routePath,
                'permission_code' => $permissionCode,
                'sort' => $sort,
                'visible' => $visible,
                'module' => $moduleName,
            ];
        }

        return $parsed;
    }

    /**
     * @return list<string>
     */
    private function parseStringList(mixed $value, string $field, string $source): array
    {
        if (!is_array($value)) {
            throw new ModuleConfigException(sprintf('Field "%s" must be a list of strings in %s.', $field, $source));
        }

        $result = [];
        foreach ($value as $item) {
            if (!is_string($item) || trim($item) === '') {
                throw new ModuleConfigException(sprintf('Field "%s" contains invalid non-string item in %s.', $field, $source));
            }
            $result[] = trim($item);
        }

        return $result;
    }

    /**
     * 按 Kahn 拓扑排序校验依赖完整性、分层单向约束与同层规则，检测循环依赖并生成确定性加载顺序。
     */
    private function validateDependenciesAndSort(): void
    {
        /** @var array<string, int> $inDegree */
        $inDegree = [];
        /** @var array<string, list<string>> $dependents */
        $dependents = [];

        foreach ($this->modules as $name => $module) {
            $inDegree[$name] = 0;
            $dependents[$name] = [];
        }

        foreach ($this->modules as $name => $module) {
            foreach ($module['requires'] as $dep) {
                if ($dep === $name) {
                    throw new ModuleConfigException(sprintf('Module "%s" cannot depend on itself.', $name));
                }
                if (!isset($this->modules[$dep])) {
                    throw new ModuleConfigException(sprintf('Module "%s" requires missing module "%s".', $name, $dep));
                }

                $depLayer = $this->modules[$dep]['layer'];
                if ($module['layer'] === self::LAYER_CORE && $depLayer === self::LAYER_BUSINESS) {
                    throw new ModuleConfigException(sprintf(
                        'Illegal cross-layer dependency: core module "%s" cannot depend on business module "%s".',
                        $name,
                        $dep
                    ));
                }

                if (
                    $module['layer'] === self::LAYER_BUSINESS
                    && $depLayer === self::LAYER_BUSINESS
                    && !in_array($dep, $module['allow_same_layer_requires'], true)
                ) {
                    throw new ModuleConfigException(sprintf(
                        'Business module "%s" cannot directly depend on peer business module "%s" without explicit allow_same_layer_requires waiver.',
                        $name,
                        $dep
                    ));
                }

                $dependents[$dep][] = $name;
                $inDegree[$name]++;
            }
        }

        $ready = [];
        foreach ($inDegree as $name => $deg) {
            if ($deg === 0) {
                $ready[] = $name;
            }
        }
        sort($ready);

        $ordered = [];
        while ($ready !== []) {
            $current = array_shift($ready);
            $ordered[] = $current;

            $unlocked = [];
            foreach ($dependents[$current] as $child) {
                $inDegree[$child]--;
                if ($inDegree[$child] === 0) {
                    $unlocked[] = $child;
                }
            }

            if ($unlocked !== []) {
                $ready = array_merge($ready, $unlocked);
                sort($ready);
            }
        }

        if (count($ordered) !== count($this->modules)) {
            $cyclic = [];
            foreach ($inDegree as $name => $deg) {
                if ($deg > 0) {
                    $cyclic[] = $name;
                }
            }
            sort($cyclic);

            throw new ModuleConfigException(sprintf(
                'Circular module dependency detected involving: %s.',
                implode(', ', $cyclic)
            ));
        }

        $this->orderedNames = $ordered;
    }

    private function validateListeners(): void
    {
        foreach ($this->orderedModules() as $module) {
            foreach ($module['listeners'] as $entries) {
                foreach ($entries as [$listenerClass, $method]) {
                    try {
                        EventBus::assertValidListener($listenerClass, $method);
                    } catch (InvalidArgumentException $e) {
                        throw new ModuleConfigException(sprintf(
                            'Invalid listener in module "%s": %s',
                            $module['name'],
                            $e->getMessage()
                        ), 0, $e);
                    }
                }
            }
        }
    }

    /**
     * 启动期校验模块声明的 CLI 命令类有效性及命令名全局唯一性，避免运行期才暴露注册冲突。
     */
    private function validateCommands(): void
    {
        foreach ($this->orderedModules() as $module) {
            foreach ($module['commands'] as $commandClass) {
                if (!class_exists($commandClass)) {
                    throw new ModuleConfigException(sprintf(
                        'Invalid command in module "%s": class %s does not exist.',
                        $module['name'],
                        $commandClass
                    ));
                }

                $reflection = new ReflectionClass($commandClass);
                if ($reflection->isAbstract() || !$reflection->isSubclassOf(SymfonyCommand::class)) {
                    throw new ModuleConfigException(sprintf(
                        'Invalid command in module "%s": %s must be a concrete subclass of %s.',
                        $module['name'],
                        $commandClass,
                        SymfonyCommand::class
                    ));
                }

                /** @var class-string<SymfonyCommand> $typedCommandClass */
                $typedCommandClass = $commandClass;
                $commandName = self::resolveCommandName($reflection, $typedCommandClass);
                if ($commandName === '') {
                    throw new ModuleConfigException(sprintf(
                        'Invalid command in module "%s": %s must define a non-empty command name via #[AsCommand] or defaultName.',
                        $module['name'],
                        $commandClass
                    ));
                }

                if (isset($this->commandOwners[$commandName])) {
                    throw new ModuleConfigException(sprintf(
                        'Duplicate command name "%s" declared by modules "%s" and "%s".',
                        $commandName,
                        $this->commandOwners[$commandName],
                        $module['name']
                    ));
                }

                $this->commandOwners[$commandName] = $module['name'];
            }
        }
    }

    /**
     * 全局校验跨模块菜单清单：
     * 1. menu.code 全局唯一；
     * 2. parent_code 存在、满足依赖可见性、满足严格 3x3 类型嵌套矩阵且森林无环；
     * 3. permission_code 必须归属本模块自身或 requires 声明的依赖模块；
     * 4. 输出父节点先于子节点的确定性拓扑序供命令行直接幂等落库。
     */
    private function validateMenus(): void
    {
        /** @var array<string, ModuleMenuManifest> $byCode */
        $byCode = [];
        /** @var array<string, int> $declarationOrder */
        $declarationOrder = [];
        $seq = 0;

        foreach ($this->orderedModules() as $module) {
            foreach ($module['menus'] as $menu) {
                $code = $menu['code'];
                if (isset($byCode[$code])) {
                    throw new ModuleConfigException(sprintf(
                        'Duplicate menu code "%s" declared by modules "%s" and "%s".',
                        $code,
                        $byCode[$code]['module'],
                        $module['name']
                    ));
                }

                $byCode[$code] = $menu;
                $declarationOrder[$code] = $seq++;
            }
        }

        if ($byCode === []) {
            $this->orderedMenus = [];
            $this->menusByCode = [];

            return;
        }

        /** @var array<string, int> $inDegree */
        $inDegree = [];
        /** @var array<string, list<string>> $childrenByCode */
        $childrenByCode = [];
        foreach ($byCode as $code => $_) {
            $inDegree[$code] = 0;
            $childrenByCode[$code] = [];
        }

        foreach ($byCode as $code => $menu) {
            $moduleName = $menu['module'];
            $allowedModules = array_merge([$moduleName], $this->modules[$moduleName]['requires']);

            // 校验权限码归属本模块或其显式依赖模块
            $perm = $menu['permission_code'];
            if ($perm !== null) {
                $permOwner = $this->permissionOwners[$perm] ?? null;
                if ($permOwner === null || !in_array($permOwner, $allowedModules, true)) {
                    throw new ModuleConfigException(sprintf(
                        'Menu "%s" in module "%s" references undeclared or out-of-scope permission "%s".',
                        $code,
                        $moduleName,
                        $perm
                    ));
                }
            }

            $parentCode = $menu['parent_code'];
            $parentType = null;
            if ($parentCode !== null) {
                if ($parentCode === $code) {
                    throw new ModuleConfigException(sprintf(
                        'Menu "%s" in module "%s" cannot reference itself as parent_code.',
                        $code,
                        $moduleName
                    ));
                }
                if (!isset($byCode[$parentCode])) {
                    throw new ModuleConfigException(sprintf(
                        'Menu "%s" in module "%s" references missing parent_code "%s".',
                        $code,
                        $moduleName,
                        $parentCode
                    ));
                }

                $parentMenu = $byCode[$parentCode];
                if (!in_array($parentMenu['module'], $allowedModules, true)) {
                    throw new ModuleConfigException(sprintf(
                        'Menu "%s" in module "%s" cannot attach to parent "%s" owned by non-required module "%s".',
                        $code,
                        $moduleName,
                        $parentCode,
                        $parentMenu['module']
                    ));
                }

                $parentType = $parentMenu['type'];
                $childrenByCode[$parentCode][] = $code;
                $inDegree[$code]++;
            }

            if (!self::isValidMenuParentChildTypes($parentType, $menu['type'])) {
                throw new ModuleConfigException(sprintf(
                    'Menu "%s" (type=%d) in module "%s" violates parent-child type matrix (parent_code=%s, parent_type=%s).',
                    $code,
                    $menu['type'],
                    $moduleName,
                    $parentCode ?? 'null',
                    $parentType !== null ? (string) $parentType : 'null'
                ));
            }
        }

        // 按 Kahn 拓扑排序检测森林环并保持模块与原声明先后顺序
        $ready = [];
        foreach ($inDegree as $code => $deg) {
            if ($deg === 0) {
                $ready[] = $code;
            }
        }
        usort($ready, static fn(string $a, string $b): int => $declarationOrder[$a] <=> $declarationOrder[$b]);

        $ordered = [];
        while ($ready !== []) {
            $current = array_shift($ready);
            $ordered[] = $byCode[$current];

            $unlocked = [];
            foreach ($childrenByCode[$current] as $childCode) {
                $inDegree[$childCode]--;
                if ($inDegree[$childCode] === 0) {
                    $unlocked[] = $childCode;
                }
            }

            if ($unlocked !== []) {
                $ready = array_merge($ready, $unlocked);
                usort($ready, static fn(string $a, string $b): int => $declarationOrder[$a] <=> $declarationOrder[$b]);
            }
        }

        if (count($ordered) !== count($byCode)) {
            $cyclic = [];
            foreach ($inDegree as $code => $deg) {
                if ($deg > 0) {
                    $cyclic[] = $code;
                }
            }
            sort($cyclic);

            throw new ModuleConfigException(sprintf(
                'Circular menu parent_code detected involving: %s.',
                implode(', ', $cyclic)
            ));
        }

        $this->orderedMenus = $ordered;
        $this->menusByCode = $byCode;
    }

    /**
     * @param ReflectionClass<SymfonyCommand> $reflection
     * @param class-string<SymfonyCommand> $commandClass
     */
    private static function resolveCommandName(ReflectionClass $reflection, string $commandClass): string
    {
        $attributes = $reflection->getAttributes(AsCommand::class);
        if ($attributes !== []) {
            $instance = $attributes[0]->newInstance();
            $trimmed = trim($instance->name);
            if ($trimmed !== '') {
                return $trimmed;
            }
        }

        $staticProps = $reflection->getStaticProperties();
        $defaultName = $staticProps['defaultName'] ?? null;
        if (is_string($defaultName) && trim($defaultName) !== '') {
            return trim($defaultName);
        }

        return '';
    }

    private static function normalizeRoutePath(string $path): string
    {
        return '/' . trim($path, '/');
    }
}
