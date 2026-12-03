<?php

declare(strict_types=1);

use app\common\event\EventBus;
use app\common\module\ModuleConfigException;
use app\common\module\ModuleRegistry;

final class RegistryDemoEvent {}

final class RegistryValidListener
{
    public function handle(RegistryDemoEvent $event): void {}
}

final class RegistryStaticMethodListener
{
    public static function handle(RegistryDemoEvent $event): void {}
}

test('ModuleRegistry loads valid core and business modules in deterministic topological order and assembles EventBus', function (): void {
    $registry = new ModuleRegistry();
    $registry->loadRawManifests([
        [
            'source' => 'order/module.php',
            'manifest' => [
                'name' => 'order',
                'layer' => 'business',
                'requires' => ['system'],
                'routes' => null,
                'permissions' => ['order:item:list'],
                'listeners' => [
                    RegistryDemoEvent::class => [
                        [RegistryValidListener::class, 'handle'],
                    ],
                ],
            ],
        ],
        [
            'source' => 'system/module.php',
            'manifest' => [
                'name' => 'system',
                'layer' => 'core',
                'requires' => ['auth'],
                'routes' => null,
                'permissions' => ['system:user:list'],
                'listeners' => [],
            ],
        ],
        [
            'source' => 'auth/module.php',
            'manifest' => [
                'name' => 'auth',
                'layer' => 'core',
                'requires' => [],
                'routes' => null,
                'permissions' => ['auth:token:refresh'],
                'listeners' => [],
            ],
        ],
    ]);

    $order = array_map(static fn(array $m): string => $m['name'], $registry->orderedModules());
    expect($order)->toBe(['auth', 'system', 'order'])
        ->and($registry->permissions())->toBe([
            'order:item:list' => 'order',
            'system:user:list' => 'system',
            'auth:token:refresh' => 'auth',
        ]);

    $bus = new EventBus();
    $registry->assembleEventBus($bus);
    expect($bus->listenersFor(RegistryDemoEvent::class))->toBe([
        [RegistryValidListener::class, 'handle'],
    ]);
});

test('ModuleRegistry rejects duplicate module names and duplicate permission codes', function (): void {
    $dupName = new ModuleRegistry();
    expect(static function () use ($dupName): void {
        $dupName->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => ['name' => 'dup', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => []],
            ],
            [
                'source' => 'b/module.php',
                'manifest' => ['name' => 'dup', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => []],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'Duplicate module name');

    $dupPerm = new ModuleRegistry();
    expect(static function () use ($dupPerm): void {
        $dupPerm->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => ['system:user:list'], 'listeners' => []],
            ],
            [
                'source' => 'b/module.php',
                'manifest' => ['name' => 'beta', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => ['system:user:list'], 'listeners' => []],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'Duplicate permission code');
});

test('ModuleRegistry rejects cycles, missing dependencies, illegal cross-layer and default business-to-business dependencies', function (): void {
    // Cycle: alpha -> beta -> alpha
    $cyclic = new ModuleRegistry();
    expect(static function () use ($cyclic): void {
        $cyclic->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => ['beta'], 'routes' => null, 'permissions' => [], 'listeners' => []]],
            ['source' => 'b', 'manifest' => ['name' => 'beta', 'layer' => 'core', 'requires' => ['alpha'], 'routes' => null, 'permissions' => [], 'listeners' => []]],
        ]);
    })->toThrow(ModuleConfigException::class, 'Circular module dependency');

    // Missing dependency
    $missing = new ModuleRegistry();
    expect(static function () use ($missing): void {
        $missing->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'order', 'layer' => 'business', 'requires' => ['ghost'], 'routes' => null, 'permissions' => [], 'listeners' => []]],
        ]);
    })->toThrow(ModuleConfigException::class, 'missing module');

    // Illegal cross-layer: core -> business
    $crossLayer = new ModuleRegistry();
    expect(static function () use ($crossLayer): void {
        $crossLayer->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'system', 'layer' => 'core', 'requires' => ['order'], 'routes' => null, 'permissions' => [], 'listeners' => []]],
            ['source' => 'b', 'manifest' => ['name' => 'order', 'layer' => 'business', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => []]],
        ]);
    })->toThrow(ModuleConfigException::class, 'Illegal cross-layer dependency');

    // Default business-to-business peer dependency rejected
    $peerBusiness = new ModuleRegistry();
    expect(static function () use ($peerBusiness): void {
        $peerBusiness->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'order', 'layer' => 'business', 'requires' => ['crm'], 'routes' => null, 'permissions' => [], 'listeners' => []]],
            ['source' => 'b', 'manifest' => ['name' => 'crm', 'layer' => 'business', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => []]],
        ]);
    })->toThrow(ModuleConfigException::class, 'peer business module');
});

test('ModuleRegistry rejects invalid listeners and duplicate routes', function (): void {
    $badListener = new ModuleRegistry();
    expect(static function () use ($badListener): void {
        $badListener->loadRawManifests([
            [
                'source' => 'a',
                'manifest' => [
                    'name' => 'order',
                    'layer' => 'business',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => [],
                    'listeners' => [
                        RegistryDemoEvent::class => [
                            [RegistryStaticMethodListener::class, 'handle'],
                        ],
                    ],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'Invalid listener');

    $routeFileA = __FILE__;
    $routeFileB = dirname(__DIR__, 2) . '/Pest.php';
    $dupRoutes = new ModuleRegistry();
    $dupRoutes->loadRawManifests([
        ['source' => 'a', 'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => [], 'routes' => $routeFileA, 'permissions' => [], 'listeners' => []]],
        ['source' => 'b', 'manifest' => ['name' => 'beta', 'layer' => 'core', 'requires' => [], 'routes' => $routeFileB, 'permissions' => [], 'listeners' => []]],
    ]);

    expect(static function () use ($dupRoutes): void {
        $dupRoutes->registerRoutes(static fn(string $file): array => [
            ['method' => 'GET', 'path' => '/api/v1/shared-path'],
        ]);
    })->toThrow(ModuleConfigException::class, 'Duplicate route');
});
