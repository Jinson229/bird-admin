<?php

declare(strict_types=1);

use app\common\event\EventBus;
use app\common\module\ModuleConfigException;
use app\common\module\ModuleRegistry;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command as SymfonyCommand;

final class RegistryDemoEvent {}

#[AsCommand(name: 'demo:ping', description: 'Demo command A')]
final class RegistryValidCommandA extends SymfonyCommand {}

#[AsCommand(name: 'demo:pong', description: 'Demo command B')]
final class RegistryValidCommandB extends SymfonyCommand {}

#[AsCommand(name: 'demo:ping', description: 'Duplicate command name')]
final class RegistryDuplicateNameCommand extends SymfonyCommand {}

abstract class RegistryAbstractCommand extends SymfonyCommand {}

final class RegistryUnnamedCommand extends SymfonyCommand {}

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

test('ModuleRegistry loads valid module commands in topological order and rejects invalid or duplicate command declarations', function (): void {
    $valid = new ModuleRegistry();
    $valid->loadRawManifests([
        [
            'source' => 'order/module.php',
            'manifest' => [
                'name' => 'order',
                'layer' => 'business',
                'requires' => ['system'],
                'routes' => null,
                'permissions' => [],
                'listeners' => [],
                'commands' => [RegistryValidCommandB::class],
            ],
        ],
        [
            'source' => 'system/module.php',
            'manifest' => [
                'name' => 'system',
                'layer' => 'core',
                'requires' => [],
                'routes' => null,
                'permissions' => [],
                'listeners' => [],
                'commands' => [RegistryValidCommandA::class],
            ],
        ],
    ]);

    expect($valid->commands())->toBe([
        RegistryValidCommandA::class,
        RegistryValidCommandB::class,
    ]);

    // 1. 不存在的命令类
    $missingCmd = new ModuleRegistry();
    expect(static function () use ($missingCmd): void {
        $missingCmd->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => [], 'commands' => ['NonExistentCommandClass']]],
        ]);
    })->toThrow(ModuleConfigException::class, 'does not exist');

    // 2. 抽象类
    $abstractCmd = new ModuleRegistry();
    expect(static function () use ($abstractCmd): void {
        $abstractCmd->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => [], 'commands' => [RegistryAbstractCommand::class]]],
        ]);
    })->toThrow(ModuleConfigException::class, 'concrete subclass');

    // 3. 非 Symfony Command 子类
    $notCmd = new ModuleRegistry();
    expect(static function () use ($notCmd): void {
        $notCmd->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => [], 'commands' => [RegistryDemoEvent::class]]],
        ]);
    })->toThrow(ModuleConfigException::class, 'concrete subclass');

    // 4. 缺少命令名
    $unnamedCmd = new ModuleRegistry();
    expect(static function () use ($unnamedCmd): void {
        $unnamedCmd->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => [], 'commands' => [RegistryUnnamedCommand::class]]],
        ]);
    })->toThrow(ModuleConfigException::class, 'non-empty command name');

    // 5. 跨模块命令重名
    $dupCmd = new ModuleRegistry();
    expect(static function () use ($dupCmd): void {
        $dupCmd->loadRawManifests([
            ['source' => 'a', 'manifest' => ['name' => 'alpha', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => [], 'commands' => [RegistryValidCommandA::class]]],
            ['source' => 'b', 'manifest' => ['name' => 'beta', 'layer' => 'core', 'requires' => [], 'routes' => null, 'permissions' => [], 'listeners' => [], 'commands' => [RegistryDuplicateNameCommand::class]]],
        ]);
    })->toThrow(ModuleConfigException::class, 'Duplicate command name "demo:ping"');
});
