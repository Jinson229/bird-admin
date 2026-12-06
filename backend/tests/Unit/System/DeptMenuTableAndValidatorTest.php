<?php

declare(strict_types=1);

use app\common\exception\ValidationException;
use app\common\module\ModuleRegistry;
use app\module\system\enum\MenuType;
use app\module\system\table\DeptTable;
use app\module\system\table\MenuTable;
use app\module\system\validator\DeptValidator;
use app\module\system\validator\MenuValidator;

function buildTestRegistryWithSystemPerms(): ModuleRegistry
{
    $registry = new ModuleRegistry();
    $registry->loadRawManifests([
        [
            'source' => 'system/module.php',
            'manifest' => [
                'name' => 'system',
                'layer' => 'core',
                'requires' => [],
                'routes' => null,
                'permissions' => [
                    'system:user:list',
                    'system:user:create',
                    'system:dept:list',
                    'system:menu:list',
                ],
                'listeners' => [],
            ],
        ],
    ]);

    return $registry;
}

test('DeptTable and MenuTable enforce strict whitelists without static state or generated columns', function (): void {
    expect(DeptTable::DEFAULT_COLUMNS)->not->toContain('parent_id_key')
        ->and(DeptTable::WRITABLE_COLUMNS)->not->toContain('parent_id_key')
        ->and(DeptTable::WRITABLE_COLUMNS)->not->toContain('id')
        ->and(MenuTable::WRITABLE_COLUMNS)->not->toContain('id');

    $deptNormalized = DeptTable::normalizeRow([
        'id' => '10',
        'parent_id' => '1',
        'ancestors' => '/1/',
        'name' => '研发部',
        'sort' => '5',
        'status' => '1',
        'remark' => '核心团队',
        'created_at' => '2026-12-06 10:00:00',
        'updated_at' => '2026-12-06 10:00:00',
    ]);
    expect($deptNormalized['id'])->toBe(10)
        ->and($deptNormalized['parent_id'])->toBe(1)
        ->and($deptNormalized['created_at'])->toBe('2026-12-06T10:00:00+08:00');

    $menuNormalized = MenuTable::normalizeRow([
        'id' => '20',
        'parent_id' => null,
        'code' => 'system',
        'type' => '1',
        'title' => '系统管理',
        'icon' => 'Settings',
        'route_path' => null,
        'permission_code' => null,
        'sort' => '10',
        'visible' => 1,
        'status' => 1,
        'created_at' => '2026-12-06 10:00:00',
        'updated_at' => '2026-12-06 10:00:00',
    ]);
    expect($menuNormalized['id'])->toBe(20)
        ->and($menuNormalized['visible'])->toBeTrue()
        ->and($menuNormalized['parent_id'])->toBeNull();
});

test('DeptValidator validates list filters, create defaults, update flags, and 422 boundaries', function (): void {
    expect(DeptValidator::validateList(['name' => '  研发  ', 'status' => '1']))->toBe([
        'name' => '研发',
        'status' => 1,
    ]);
    expect(DeptValidator::validateList([]))->toBe(['name' => null, 'status' => null]);

    expect(static fn() => DeptValidator::validateList(['status' => '2']))->toThrow(ValidationException::class);
    expect(static fn() => DeptValidator::validateList(['status' => true]))->toThrow(ValidationException::class);

    $created = DeptValidator::validateCreate(['name' => '  总部  ']);
    expect($created)->toBe([
        'name' => '总部',
        'parent_id' => null,
        'sort' => 0,
        'status' => 1,
        'remark' => '',
    ]);

    $updated = DeptValidator::validateUpdate(['name' => '新研发部', 'status' => 0, 'parent_id' => null]);
    expect($updated['has_parent_id'])->toBeTrue()
        ->and($updated['parent_id'])->toBeNull()
        ->and($updated['has_sort'])->toBeFalse()
        ->and($updated['status'])->toBe(0);

    expect(static fn() => DeptValidator::validateCreate(['name' => 'A', 'parent_id' => '']))->toThrow(ValidationException::class);
    expect(static fn() => DeptValidator::validateCreate(['name' => 'A', 'parent_id' => 0]))->toThrow(ValidationException::class);
    expect(static fn() => DeptValidator::validateCreate(['name' => 'A', 'status' => true]))->toThrow(ValidationException::class);
});

test('MenuValidator enforces full field specs, immutable code, whitelist icons, type constraints, and registered permissions', function (): void {
    $registry = buildTestRegistryWithSystemPerms();

    expect(MenuValidator::validateList(['title' => '用户', 'status' => '1', 'type' => '2']))->toBe([
        'title' => '用户',
        'status' => 1,
        'type' => 2,
    ]);
    expect(static fn() => MenuValidator::validateList(['type' => '4']))->toThrow(ValidationException::class);

    // 1. 合法目录、页面菜单、按钮
    $dir = MenuValidator::validateCreate([
        'code' => 'system',
        'type' => MenuType::DIRECTORY->value,
        'title' => '系统管理',
        'icon' => 'Settings',
    ], $registry);
    expect($dir['visible'])->toBeTrue()->and($dir['route_path'])->toBeNull()->and($dir['permission_code'])->toBeNull();

    $page = MenuValidator::validateCreate([
        'code' => 'system.users',
        'parent_id' => 1,
        'type' => MenuType::MENU->value,
        'title' => '管理员管理',
        'icon' => 'Users',
        'route_path' => '/system/users',
        'permission_code' => 'system:user:list',
    ], $registry);
    expect($page['route_path'])->toBe('/system/users')->and($page['permission_code'])->toBe('system:user:list');

    $button = MenuValidator::validateCreate([
        'code' => 'system.users.create',
        'parent_id' => 2,
        'type' => MenuType::BUTTON->value,
        'title' => '新建管理员',
        'permission_code' => 'system:user:create',
        'visible' => true, // 按钮必须强制归一化为 false
    ], $registry);
    expect($button['visible'])->toBeFalse()->and($button['icon'])->toBeNull();

    // 2. 拒绝目录绑权限或路径
    expect(static fn() => MenuValidator::validateCreate([
        'code' => 'bad.dir',
        'type' => MenuType::DIRECTORY->value,
        'title' => '坏目录',
        'permission_code' => 'system:user:list',
    ], $registry))->toThrow(ValidationException::class);

    // 3. 拒绝未注册权限码
    expect(static fn() => MenuValidator::validateCreate([
        'code' => 'bad.btn',
        'parent_id' => 2,
        'type' => MenuType::BUTTON->value,
        'title' => '未注册按钮',
        'permission_code' => 'system:user:not-registered',
    ], $registry))->toThrow(ValidationException::class);

    // 4. 拒绝非白名单图标与显式空串
    expect(static fn() => MenuValidator::validateCreate([
        'code' => 'bad.icon',
        'type' => MenuType::DIRECTORY->value,
        'title' => '坏图标',
        'icon' => 'NotInWhitelist',
    ], $registry))->toThrow(ValidationException::class);

    expect(static fn() => MenuValidator::validateCreate([
        'code' => 'empty.icon',
        'type' => MenuType::DIRECTORY->value,
        'title' => '空图标',
        'icon' => '',
    ], $registry))->toThrow(ValidationException::class);

    // 5. 拒绝编辑修改不可变 code
    expect(static fn() => MenuValidator::validateUpdate([
        'code' => 'system.renamed',
        'type' => MenuType::DIRECTORY->value,
        'title' => '系统管理',
    ], 'system', $registry))->toThrow(ValidationException::class);

    // 提交相同 code 则允许通过
    $sameCodeUpdate = MenuValidator::validateUpdate([
        'code' => 'system',
        'type' => MenuType::DIRECTORY->value,
        'title' => '系统设置',
    ], 'system', $registry);
    expect($sameCodeUpdate['title'])->toBe('系统设置');

    // 6. 拒绝非法站内路径（//evil、/\example.com 或包含 ..）
    expect(static fn() => MenuValidator::validateCreate([
        'code' => 'bad.route',
        'type' => MenuType::MENU->value,
        'title' => '外链',
        'route_path' => '//evil.example.com',
    ], $registry))->toThrow(ValidationException::class);

    expect(static fn() => MenuValidator::validateCreate([
        'code' => 'bad.backslash',
        'type' => MenuType::MENU->value,
        'title' => '反斜杠外链',
        'route_path' => '/\\example.com',
    ], $registry))->toThrow(ValidationException::class);

    // 7. 精确解析超过 JS Number.MAX_SAFE_INTEGER 的 64 位十进制字符串 ID，不丢失精度
    $bigDept = DeptValidator::validateCreate([
        'name' => '大主键子部',
        'parent_id' => '9007199254740993',
    ]);
    $bigMenu = MenuValidator::validateCreate([
        'code' => 'big.parent.page',
        'parent_id' => '9007199254740993',
        'type' => MenuType::MENU->value,
        'title' => '大主键页面',
        'route_path' => '/system/big',
    ], $registry);
    expect($bigDept['parent_id'])->toBe(9007199254740993)
        ->and($bigMenu['parent_id'])->toBe(9007199254740993);

    // 8. 后台一键同步菜单参数校验（仅允许严格布尔 reset，默认 false）
    expect(MenuValidator::validateSync([]))->toBe(['reset' => false])
        ->and(MenuValidator::validateSync(['reset' => true]))->toBe(['reset' => true])
        ->and(static fn() => MenuValidator::validateSync(['reset' => 'true']))->toThrow(ValidationException::class)
        ->and(static fn() => MenuValidator::validateSync(['reset' => 1]))->toThrow(ValidationException::class);
});
