<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\exception\ConflictException;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\common\module\ModuleRegistry;
use app\module\system\api\DeptApi;
use app\module\system\enum\MenuType;
use app\module\system\service\DeptService;
use app\module\system\service\MenuService;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

function withInMemoryOrgConn(callable $fn): void
{
    $conn = new InMemoryUserConnection('mysql');
    Context::destroy();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    try {
        $fn($conn);
    } finally {
        Context::destroy();
    }
}

function buildOrgTestRegistry(): ModuleRegistry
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

test('DeptService enforces ancestors recomputation, 512-byte limit, symmetric status invariant, cycle prevention, and delete guards', function (): void {
    withInMemoryOrgConn(static function (InMemoryUserConnection $conn): void {
        $service = new DeptService();

        $root = $service->create(['name' => '总公司', 'parent_id' => null, 'sort' => 1, 'status' => 1, 'remark' => '总部']);
        $rd = $service->create(['name' => '研发中心', 'parent_id' => $root['id'], 'sort' => 1, 'status' => 1, 'remark' => '']);
        $backend = $service->create(['name' => '后端组', 'parent_id' => $rd['id'], 'sort' => 1, 'status' => 1, 'remark' => '']);
        $ops = $service->create(['name' => '运维中心', 'parent_id' => $root['id'], 'sort' => 2, 'status' => 1, 'remark' => '']);

        expect($root['ancestors'])->toBe('/')
            ->and($rd['ancestors'])->toBe('/' . $root['id'] . '/')
            ->and($backend['ancestors'])->toBe('/' . $root['id'] . '/' . $rd['id'] . '/');

        // 1. 同父重名（含根部门）返 409
        expect(static fn() => $service->create(['name' => '总公司', 'parent_id' => null, 'sort' => 2, 'status' => 1, 'remark' => '']))
            ->toThrow(ConflictException::class);

        // 2. 不存在的父部门返 422
        expect(static fn() => $service->create(['name' => '游离部', 'parent_id' => 9999, 'sort' => 0, 'status' => 1, 'remark' => '']))
            ->toThrow(ValidationException::class);

        // 3. 移动研发中心至运维中心下：原子重算自身与后端组 ancestors
        $movedRd = $service->update($rd['id'], [
            'name' => '研发中心',
            'has_parent_id' => true,
            'parent_id' => $ops['id'],
            'has_sort' => false,
            'sort' => 0,
            'status' => 1,
            'has_remark' => false,
            'remark' => '',
        ]);
        $reloadedBackend = $service->detail($backend['id']);
        expect($movedRd['ancestors'])->toBe('/' . $root['id'] . '/' . $ops['id'] . '/')
            ->and($reloadedBackend['ancestors'])->toBe('/' . $root['id'] . '/' . $ops['id'] . '/' . $rd['id'] . '/');

        // 4. 移动至自身或子孙返 409
        expect(static fn() => $service->update($rd['id'], [
            'name' => '研发中心',
            'has_parent_id' => true,
            'parent_id' => $backend['id'],
            'has_sort' => false,
            'sort' => 0,
            'status' => 1,
            'has_remark' => false,
            'remark' => '',
        ]))->toThrow(ConflictException::class);

        // 5. 512 字节 ancestors 长度超限返 422
        $deepId = $conn->seedDept([
            'id' => 500,
            'parent_id' => $root['id'],
            'ancestors' => '/' . str_repeat('1/', 255), // 511 字节
            'name' => '深层部门',
            'status' => 1,
        ]);
        expect(static fn() => $service->create(['name' => '超限子部', 'parent_id' => $deepId, 'sort' => 0, 'status' => 1, 'remark' => '']))
            ->toThrow(ValidationException::class);

        // 6. 对称状态不变量：存在启用子部门禁禁用（409）；父禁用时禁创建启用子部门（409），允许创建禁用子部门
        expect(static fn() => $service->update($rd['id'], [
            'name' => '研发中心',
            'has_parent_id' => false,
            'parent_id' => null,
            'has_sort' => false,
            'sort' => 0,
            'status' => 0,
            'has_remark' => false,
            'remark' => '',
        ]))->toThrow(ConflictException::class);

        $disabledLeaf = $service->create(['name' => '停用部门', 'parent_id' => $root['id'], 'sort' => 9, 'status' => 0, 'remark' => '']);
        expect(static fn() => $service->create(['name' => '启用子部', 'parent_id' => $disabledLeaf['id'], 'sort' => 0, 'status' => 1, 'remark' => '']))
            ->toThrow(ConflictException::class);
        $disabledChild = $service->create(['name' => '禁用子部', 'parent_id' => $disabledLeaf['id'], 'sort' => 0, 'status' => 0, 'remark' => '']);
        expect($disabledChild['status'])->toBe(0);

        // 启用父为禁用态的子部门返 409
        expect(static fn() => $service->update($disabledChild['id'], [
            'name' => '禁用子部',
            'has_parent_id' => false,
            'parent_id' => null,
            'has_sort' => false,
            'sort' => 0,
            'status' => 1,
            'has_remark' => false,
            'remark' => '',
        ]))->toThrow(ConflictException::class);

        // 7. 列表筛选保留祖先链 & 下拉选项截断禁用节点
        $filtered = $service->listTree(['name' => '后端', 'status' => null]);
        expect($filtered)->toHaveCount(1)
            ->and($filtered[0]['name'])->toBe('总公司')
            ->and($filtered[0]['children'][0]['name'])->toBe('运维中心')
            ->and($filtered[0]['children'][0]['children'][0]['children'][0]['name'])->toBe('后端组');

        $options = $service->listEnabledOptions();
        $optionRootChildren = array_map(static fn(array $n): string => (string) $n['name'], $options[0]['children']);
        expect($optionRootChildren)->not->toContain('停用部门');

        // 8. 删除护栏：有子部门（409）、有管理员归属（409）、干净叶子可删
        expect(static fn() => $service->delete($rd['id']))->toThrow(ConflictException::class);

        $conn->seedUser(['username' => 'dev1', 'dept_id' => $backend['id'], 'status' => 1]);
        expect(static fn() => $service->delete($backend['id']))->toThrow(ConflictException::class);

        $service->delete($disabledChild['id']);
        $service->delete($disabledLeaf['id']);
        expect(static fn() => $service->detail($disabledLeaf['id']))->toThrow(NotFoundException::class);
    });
});

test('DeptApi batch findByIds avoids N+1 and getDescendantIds avoids prefix collisions like /1/ vs /12/', function (): void {
    withInMemoryOrgConn(static function (InMemoryUserConnection $conn): void {
        $conn->seedDept(['id' => 1, 'parent_id' => null, 'ancestors' => '/', 'name' => '集团', 'status' => 1]);
        $conn->seedDept(['id' => 2, 'parent_id' => 1, 'ancestors' => '/1/', 'name' => '一部', 'status' => 1]);
        $conn->seedDept(['id' => 12, 'parent_id' => null, 'ancestors' => '/', 'name' => '十二集团', 'status' => 1]);
        $conn->seedDept(['id' => 13, 'parent_id' => 12, 'ancestors' => '/12/', 'name' => '十二部子部', 'status' => 1]);

        $api = new DeptApi(new DeptService());
        $conn->executedSql = [];
        expect($api->findByIds([]))->toBe([])
            ->and($conn->executedSql)->toBe([]);

        $summaries = $api->findByIds([1, 1, 12, 999]);
        expect(array_keys($summaries))->toBe([1, 12])
            ->and($summaries[1]['name'])->toBe('集团')
            ->and($conn->executedSql)->toHaveCount(1);

        // 查询 1 的子树必须只包含 [1, 2]，绝不把 ancestors='/12/' 的 13 误算进去
        expect($api->getDescendantIds(1))->toBe([1, 2])
            ->and($api->getDescendantIds(12))->toBe([12, 13])
            ->and($api->getDescendantIds(999))->toBe([]);
    });
});

test('MenuService enforces full-tree invariants on update and truncates disabled/hidden subtrees in navigation', function (): void {
    withInMemoryOrgConn(static function (InMemoryUserConnection $conn): void {
        $registry = buildOrgTestRegistry();
        $service = new MenuService($registry);

        $dirSys = $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'system',
            'type' => MenuType::DIRECTORY->value,
            'title' => '系统管理',
            'icon' => 'Settings',
            'sort' => 10,
        ]);
        $pageUsers = $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'system.users',
            'parent_id' => $dirSys['id'],
            'type' => MenuType::MENU->value,
            'title' => '管理员管理',
            'icon' => 'Users',
            'route_path' => '/system/users',
            'permission_code' => 'system:user:list',
            'sort' => 10,
        ]);
        $btnCreate = $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'system.users.create',
            'parent_id' => $pageUsers['id'],
            'type' => MenuType::BUTTON->value,
            'title' => '新建管理员',
            'permission_code' => 'system:user:create',
            'sort' => 10,
        ]);

        // 1. 修改已有子节点的目录为 BUTTON -> 全树校验拒返 422
        expect(static fn() => $service->update(new \app\common\auth\AuthContext(1, [], ['all' => true], true), $dirSys['id'], [
            'type' => MenuType::BUTTON->value,
            'parent_id' => $pageUsers['id'],
            'title' => '坏变更',
            'permission_code' => 'system:user:list',
            'status' => 1,
        ]))->toThrow(ConflictException::class); // 先撞成环 409

        $otherPage = $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'standalone.page',
            'type' => MenuType::MENU->value,
            'title' => '独立页',
            'route_path' => '/standalone',
            'permission_code' => 'system:dept:list',
            'sort' => 20,
        ]);
        // 把已有子页面的目录改成 BUTTON 挂到另一页面下 -> 下方已有子节点违规返 422
        expect(static fn() => $service->update(new \app\common\auth\AuthContext(1, [], ['all' => true], true), $dirSys['id'], [
            'type' => MenuType::BUTTON->value,
            'parent_id' => $otherPage['id'],
            'title' => '目录变按钮',
            'permission_code' => 'system:user:list',
            'status' => 1,
        ]))->toThrow(ValidationException::class);

        // 2. 删除存在子节点返 409，删叶子按钮成功
        expect(static fn() => $service->delete(new \app\common\auth\AuthContext(1, [], ['all' => true], true), $pageUsers['id']))->toThrow(ConflictException::class);
        $service->delete(new \app\common\auth\AuthContext(1, [], ['all' => true], true), $btnCreate['id']);

        // 3. 导航树测试：新增隐藏目录与禁用目录，内部各挂启用可见页面菜单
        $hiddenDir = $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'hidden.dir',
            'type' => MenuType::DIRECTORY->value,
            'title' => '隐藏目录',
            'visible' => false,
            'status' => 1,
        ]);
        $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'hidden.child',
            'parent_id' => $hiddenDir['id'],
            'type' => MenuType::MENU->value,
            'title' => '隐藏目录内页面',
            'route_path' => '/hidden-child',
            'visible' => true,
            'status' => 1,
        ]);
        $disabledDir = $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'disabled.dir',
            'type' => MenuType::DIRECTORY->value,
            'title' => '禁用目录',
            'visible' => true,
            'status' => 0,
        ]);
        $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'disabled.child',
            'parent_id' => $disabledDir['id'],
            'type' => MenuType::MENU->value,
            'title' => '禁用目录内页面',
            'route_path' => '/disabled-child',
            'visible' => true,
            'status' => 1,
        ]);

        // 空壳目录（无页面菜单）
        $service->create(new \app\common\auth\AuthContext(1, [], ['all' => true], true), [
            'code' => 'empty.dir',
            'type' => MenuType::DIRECTORY->value,
            'title' => '空目录',
            'visible' => true,
            'status' => 1,
        ]);

        $superAuth = new AuthContext(1, [], ['all' => true], true);
        $superNav = $service->buildNavigationTree($superAuth);
        $topCodes = array_map(static fn(array $n): string => (string) $n['code'], $superNav);
        expect($topCodes)->toBe(['system', 'standalone.page'])
            ->and($superNav[0]['children'])->toHaveCount(1)
            ->and($superNav[0]['children'][0]['code'])->toBe('system.users')
            ->and(array_keys($superNav[0]['children'][0]))->toBe([
                'id', 'code', 'type', 'title', 'is_custom_title', 'icon', 'route_path', 'permission_code', 'sort', 'children',
            ]);

        // 无权普通用户：system 目录因唯一子菜单无权被裁剪为空壳，仅剩无结果 []
        $noPermAuth = new AuthContext(2, [], [], false);
        expect($service->buildNavigationTree($noPermAuth))->toBe([]);

        // 仅持有 system:dept:list 的普通用户：只看到 standalone.page
        $deptOnlyAuth = new AuthContext(3, ['system:dept:list'], [], false);
        $deptNav = $service->buildNavigationTree($deptOnlyAuth);
        expect(array_map(static fn(array $n): string => (string) $n['code'], $deptNav))->toBe(['standalone.page']);
    });
});

test('BaseTable::isDuplicateKeyException identifies MySQL 1062 duplicate key violations accurately', function (): void {
    $dupPdo = new PDOException('Duplicate entry', 23000);
    $dupPdo->errorInfo = ['23000', 1062, 'Duplicate entry'];
    $dupQueryEx = new Illuminate\Database\QueryException('mysql', 'insert into sys_dept ...', [], $dupPdo);

    $otherPdo = new PDOException('Other error', 23000);
    $otherPdo->errorInfo = ['23000', 1452, 'Foreign key violation'];
    $otherQueryEx = new Illuminate\Database\QueryException('mysql', 'insert into sys_dept ...', [], $otherPdo);

    expect(BaseTable::isDuplicateKeyException($dupQueryEx))->toBeTrue()
        ->and(BaseTable::isDuplicateKeyException($otherQueryEx))->toBeFalse();
});
