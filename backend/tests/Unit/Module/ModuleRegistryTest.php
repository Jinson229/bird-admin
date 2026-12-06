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

test('ModuleRegistry validates menus in parent-child topological order and exposes permissionOptions', function (): void {
    $registry = new ModuleRegistry();
    $registry->loadRawManifests([
        [
            'source' => 'order/module.php',
            'manifest' => [
                'name' => 'order',
                'layer' => 'business',
                'requires' => ['system'],
                'routes' => null,
                'permissions' => ['order:item:list', 'order:item:create'],
                'listeners' => [],
                'menus' => [
                    [
                        'code' => 'order.items.create',
                        'parent_code' => 'order.items',
                        'type' => ModuleRegistry::MENU_TYPE_BUTTON,
                        'title' => '新建订单',
                        'permission_code' => 'order:item:create',
                        'sort' => 10,
                    ],
                    [
                        'code' => 'order.items',
                        'parent_code' => 'system',
                        'type' => ModuleRegistry::MENU_TYPE_MENU,
                        'title' => '订单管理',
                        'icon' => 'ClipboardList',
                        'route_path' => '/order/items',
                        'permission_code' => 'system:user:list',
                        'sort' => 20,
                    ],
                ],
            ],
        ],
        [
            'source' => 'system/module.php',
            'manifest' => [
                'name' => 'system',
                'layer' => 'core',
                'requires' => [],
                'routes' => null,
                'permissions' => ['system:user:list'],
                'listeners' => [],
                'menus' => [
                    [
                        'code' => 'system',
                        'parent_code' => null,
                        'type' => ModuleRegistry::MENU_TYPE_DIRECTORY,
                        'title' => '系统管理',
                        'icon' => 'Settings',
                        'sort' => 10,
                    ],
                ],
            ],
        ],
    ]);

    $codes = array_map(static fn(array $m): string => $m['code'], $registry->menus());
    expect($codes)->toBe(['system', 'order.items', 'order.items.create'])
        ->and($registry->menus()[2]['visible'])->toBeFalse()
        ->and($registry->hasPermissionCode('system:user:list'))->toBeTrue()
        ->and($registry->hasPermissionCode('unknown:res:act'))->toBeFalse()
        ->and($registry->permissionOptions())->toBe([
            ['code' => 'system:user:list', 'module' => 'system'],
            ['code' => 'order:item:list', 'module' => 'order'],
            ['code' => 'order:item:create', 'module' => 'order'],
        ]);
});

test('ModuleRegistry rejects invalid menu declarations, type matrix violations, cycles, and out-of-scope permissions', function (): void {
    // 1. 重复 menu code
    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => [],
                    'listeners' => [],
                    'menus' => [['code' => 'shared.dir', 'parent_code' => null, 'type' => 1, 'title' => 'A']],
                ],
            ],
            [
                'source' => 'b/module.php',
                'manifest' => [
                    'name' => 'beta',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => [],
                    'listeners' => [],
                    'menus' => [['code' => 'shared.dir', 'parent_code' => null, 'type' => 1, 'title' => 'B']],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'Duplicate menu code');

    // 2. 目录声明 permission_code 被拒
    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => ['alpha:item:list'],
                    'listeners' => [],
                    'menus' => [['code' => 'alpha.dir', 'parent_code' => null, 'type' => 1, 'title' => '目录', 'permission_code' => 'alpha:item:list']],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'must not declare permission_code');

    // 3. 按钮作根节点、按钮挂目录下、页面菜单挂页面菜单下均被拒
    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => ['alpha:item:create'],
                    'listeners' => [],
                    'menus' => [['code' => 'alpha.btn', 'parent_code' => null, 'type' => 3, 'title' => '按钮', 'permission_code' => 'alpha:item:create']],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'violates parent-child type matrix');

    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => ['alpha:item:create'],
                    'listeners' => [],
                    'menus' => [
                        ['code' => 'alpha.dir', 'parent_code' => null, 'type' => 1, 'title' => '目录'],
                        ['code' => 'alpha.btn', 'parent_code' => 'alpha.dir', 'type' => 3, 'title' => '按钮', 'permission_code' => 'alpha:item:create'],
                    ],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'violates parent-child type matrix');

    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => [],
                    'listeners' => [],
                    'menus' => [
                        ['code' => 'alpha.page1', 'parent_code' => null, 'type' => 2, 'title' => '页面1', 'route_path' => '/a/1'],
                        ['code' => 'alpha.page2', 'parent_code' => 'alpha.page1', 'type' => 2, 'title' => '页面2', 'route_path' => '/a/2'],
                    ],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'violates parent-child type matrix');

    // 4. 目录 parent_code 成环被拒
    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => [],
                    'listeners' => [],
                    'menus' => [
                        ['code' => 'dir.a', 'parent_code' => 'dir.b', 'type' => 1, 'title' => 'A'],
                        ['code' => 'dir.b', 'parent_code' => 'dir.a', 'type' => 1, 'title' => 'B'],
                    ],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'Circular menu parent_code');

    // 5. 菜单引用未声明权限码或非白名单图标被拒
    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => ['alpha:item:list'],
                    'listeners' => [],
                    'menus' => [
                        ['code' => 'alpha.page', 'parent_code' => null, 'type' => 2, 'title' => '页', 'route_path' => '/a', 'permission_code' => 'alpha:item:missing'],
                    ],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'undeclared or out-of-scope permission');

    expect(static function (): void {
        $reg = new ModuleRegistry();
        $reg->loadRawManifests([
            [
                'source' => 'a/module.php',
                'manifest' => [
                    'name' => 'alpha',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => [],
                    'listeners' => [],
                    'menus' => [
                        ['code' => 'alpha.dir', 'parent_code' => null, 'type' => 1, 'title' => '目录', 'icon' => 'UnknownIcon'],
                    ],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'disallowed icon');

    // 6. 拒绝含反斜杠的伪站内路径（/\example.com 可被浏览器解析为站外地址）
    expect(ModuleRegistry::isValidRelativeRoutePath('/\\example.com'))->toBeFalse()
        ->and(ModuleRegistry::isValidRelativeRoutePath('/system\\users'))->toBeFalse()
        ->and(static function (): void {
            $reg = new ModuleRegistry();
            $reg->loadRawManifests([
                [
                    'source' => 'a/module.php',
                    'manifest' => [
                        'name' => 'alpha',
                        'layer' => 'core',
                        'requires' => [],
                        'routes' => null,
                        'permissions' => [],
                        'listeners' => [],
                        'menus' => [
                            ['code' => 'alpha.evil', 'parent_code' => null, 'type' => 2, 'title' => '反斜杠路径', 'route_path' => '/\\example.com'],
                        ],
                    ],
                ],
            ]);
        })->toThrow(ModuleConfigException::class, 'valid relative route_path');
});

test('ModuleRegistry enforces route permission ownership strictly within declaring module', function (): void {
    $routeFileA = __FILE__;
    $routeFileB = dirname(__DIR__, 2) . '/Pest.php';

    $registry = new ModuleRegistry();
    $registry->loadRawManifests([
        [
            'source' => 'core/module.php',
            'manifest' => [
                'name' => 'core_mod',
                'layer' => 'core',
                'requires' => [],
                'routes' => $routeFileA,
                'permissions' => ['core:item:list'],
                'listeners' => [],
            ],
        ],
        [
            'source' => 'biz/module.php',
            'manifest' => [
                'name' => 'biz_mod',
                'layer' => 'business',
                'requires' => ['core_mod'],
                'routes' => $routeFileB,
                'permissions' => ['biz:item:list'],
                'listeners' => [],
            ],
        ],
    ]);

    // 路由引用其他模块（即使是依赖模块）的权限码必须被拒
    expect(static function () use ($registry, $routeFileA): void {
        $registry->registerRoutes(static function (string $file) use ($routeFileA): array {
            if ($file === $routeFileA) {
                return [['method' => 'GET', 'path' => '/api/v1/core/items', 'permission' => 'core:item:list']];
            }

            return [['method' => 'GET', 'path' => '/api/v1/biz/items', 'permission' => 'core:item:list']];
        });
    })->toThrow(ModuleConfigException::class, 'not declared in module "biz_mod" permissions');

    // 路由引用本模块自身权限码及仅认证/公开路由通过
    $registry->registerRoutes(static function (string $file) use ($routeFileA): array {
        if ($file === $routeFileA) {
            return [['method' => 'GET', 'path' => '/api/v1/core/items', 'permission' => 'core:item:list']];
        }

        return [
            ['method' => 'GET', 'path' => '/api/v1/biz/items', 'permission' => 'biz:item:list'],
            ['method' => 'GET', 'path' => '/api/v1/biz/options', 'permission' => null],
        ];
    });
    expect(true)->toBeTrue();
});
