<?php

declare(strict_types=1);

namespace app\common\module;

use app\common\event\EventBus;
use InvalidArgumentException;
use support\Container;
use Webman\Route;

/**
 * @phpstan-type ModuleManifest array{
 *     name: string,
 *     layer: 'core'|'business',
 *     requires: list<string>,
 *     routes: string|null,
 *     permissions: list<string>,
 *     listeners: array<class-string, list<array{0: class-string, 1: string}>>,
 *     allow_same_layer_requires: list<string>,
 *     source: string
 * }
 */
final class ModuleRegistry
{
    public const string LAYER_CORE = 'core';

    public const string LAYER_BUSINESS = 'business';

    private const string NAME_PATTERN = '/^[a-z][a-z0-9_-]*$/';

    private const string PERMISSION_PATTERN = '/^[a-z0-9_-]+:[a-z0-9_-]+:[a-z0-9_-]+$/';

    /** @var array<string, ModuleManifest> */
    private array $modules = [];

    /** @var list<string> */
    private array $orderedNames = [];

    /** @var array<string, string> permission => moduleName */
    private array $permissionOwners = [];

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
     * @param (callable(string): list<array{method: string, path: string}>)|null $routeInspector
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
                    $seen[$key] = $module['name'];
                }
            }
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

        $permissions = $this->parseStringList($raw['permissions'] ?? [], 'permissions', $source);
        foreach ($permissions as $permission) {
            if (preg_match(self::PERMISSION_PATTERN, $permission) !== 1) {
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

        return [
            'name' => $name,
            'layer' => $layer,
            'requires' => array_values(array_unique($requires)),
            'routes' => $routes,
            'permissions' => $permissions,
            'listeners' => $listeners,
            'allow_same_layer_requires' => array_values(array_unique($allowSameLayer)),
            'source' => $source,
        ];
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

    private static function normalizeRoutePath(string $path): string
    {
        return '/' . trim($path, '/');
    }
}
