<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\exception\ConflictException;
use app\common\exception\ForbiddenException;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\module\system\api\RoleApi;
use app\module\system\enum\DataScopeType;
use app\module\system\enum\MenuType;
use app\module\system\service\DeptService;
use app\module\system\service\MenuService;
use app\module\system\service\RoleService;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\UserRoleTable;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

test('RoleService enforces CRUD, anti-escalation, delete guards, rbac_version bumps, and cross-service dept/menu delete blocks', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    try {
        $dept1 = $conn->seedDept(['id' => 1, 'parent_id' => null, 'ancestors' => '/', 'name' => '总公司', 'status' => 1]);
        $dept2 = $conn->seedDept(['id' => 2, 'parent_id' => 1, 'ancestors' => '/1/', 'name' => '研发部', 'status' => 1]);
        $dept3 = $conn->seedDept(['id' => 3, 'parent_id' => 1, 'ancestors' => '/1/', 'name' => '财务部', 'status' => 1]);

        $menu1 = $conn->seedMenu(['id' => 10, 'parent_id' => null, 'code' => 'sys.users', 'type' => MenuType::MENU->value, 'title' => '用户', 'route_path' => '/system/users', 'permission_code' => 'system:user:list', 'status' => 1]);
        $menu2 = $conn->seedMenu(['id' => 11, 'parent_id' => 10, 'code' => 'sys.users.delete', 'type' => MenuType::BUTTON->value, 'title' => '删用户', 'permission_code' => 'system:user:delete', 'status' => 1]);

        $superActor = new AuthContext(1, [], ['all' => true, 'self_only' => false, 'dept_ids' => []], true);
        $limitedActor = new AuthContext(
            2,
            ['system:role:list', 'system:role:create', 'system:role:update', 'system:role:delete', 'system:user:list'],
            ['all' => false, 'self_only' => false, 'dept_ids' => [$dept2]],
            false
        );

        $roleService = new RoleService();
        $deptService = new DeptService();
        $menuService = new MenuService();

        $v0 = RbacMetaTable::currentVersion();

        // 1. 超管创建高权角色（ALL + user:delete），rbac_version 递增
        $highRole = $roleService->create($superActor, [
            'code' => 'super_ops',
            'name' => '高级运维',
            'data_scope' => DataScopeType::ALL->value,
            'menu_ids' => [$menu1, $menu2],
            'status' => 1,
        ]);
        expect($highRole['code'])->toBe('super_ops')
            ->and($highRole['menu_ids'])->toBe([$menu1, $menu2])
            ->and($highRole['dept_ids'])->toBe([])
            ->and(RbacMetaTable::currentVersion())->toBe($v0 + 1);

        // 2. 重复 code 返 409；不存在 menu_id/dept_id 返 422
        expect(static fn() => $roleService->create($superActor, [
            'code' => 'SUPER_OPS',
            'name' => '重复编码',
            'data_scope' => DataScopeType::SELF->value,
        ]))->toThrow(ConflictException::class);

        expect(static fn() => $roleService->create($superActor, [
            'code' => 'bad_menu',
            'name' => '无效菜单',
            'data_scope' => DataScopeType::SELF->value,
            'menu_ids' => [9999],
        ]))->toThrow(ValidationException::class);

        expect(static fn() => $roleService->create($superActor, [
            'code' => 'bad_dept',
            'name' => '无效部门',
            'data_scope' => DataScopeType::CUSTOM->value,
            'dept_ids' => [9999],
        ]))->toThrow(ValidationException::class);

        // 3. 非超管防提权：不可创建超出自身权限码/数据范围的角色，也不可编辑或删除已有高权角色
        expect(static fn() => $roleService->create($limitedActor, [
            'code' => 'esc_perm',
            'name' => '越权功能',
            'data_scope' => DataScopeType::SELF->value,
            'menu_ids' => [$menu2], // 含 system:user:delete
        ]))->toThrow(ForbiddenException::class);

        expect(static fn() => $roleService->create($limitedActor, [
            'code' => 'esc_scope',
            'name' => '越权数据',
            'data_scope' => DataScopeType::CUSTOM->value,
            'menu_ids' => [$menu1],
            'dept_ids' => [$dept3], // 财务部不在 limitedActor.dept_ids 中
        ]))->toThrow(ForbiddenException::class);

        expect(static fn() => $roleService->update($limitedActor, $highRole['id'], [
            'name' => '尝试篡改高权角色',
            'data_scope' => DataScopeType::SELF->value,
            'status' => 0,
        ]))->toThrow(ForbiddenException::class);

        expect(static fn() => $roleService->delete($limitedActor, $highRole['id']))
            ->toThrow(ForbiddenException::class);

        // 4. 非超管创建其权限子集内的自定义角色成功
        $subRole = $roleService->create($limitedActor, [
            'code' => 'rd_viewer',
            'name' => '研发只读',
            'data_scope' => DataScopeType::CUSTOM->value,
            'menu_ids' => [$menu1],
            'dept_ids' => [$dept2],
        ]);
        expect($subRole['dept_ids'])->toBe([$dept2]);

        // 5. 被角色引用的部门与菜单不可删除（HTTP 409）
        expect(static fn() => $deptService->delete($dept2))->toThrow(ConflictException::class);
        expect(static fn() => $menuService->delete(new \app\common\auth\AuthContext(1, [], ['all' => true], true), $menu2))->toThrow(ConflictException::class);

        // 6. 被管理员绑定的角色不可删除（HTTP 409），解绑后可删除并同步清空 sys_role_menu/sys_role_dept
        $uid = $conn->seedUser(['id' => 50, 'username' => 'alice']);
        UserRoleTable::replaceForUser($uid, [$subRole['id']]);
        expect(static fn() => $roleService->delete($limitedActor, $subRole['id']))->toThrow(ConflictException::class);

        UserRoleTable::deleteByUserId($uid);
        $roleService->delete($limitedActor, $subRole['id']);
        expect(static fn() => $roleService->detail($subRole['id']))->toThrow(NotFoundException::class)
            ->and($conn->roleDepts)->toBe([]);

        // 解绑删除该角色后，原被其引用的叶子部门 dept2 现可成功删除
        $deptService->delete($dept2);
        expect(static fn() => $deptService->detail($dept2))->toThrow(NotFoundException::class);
    } finally {
        Context::destroy();
    }
});

test('RoleApi batch findByIds and findRoleSummariesByUserIds avoid N+1 queries and short-circuit empty inputs', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    try {
        $r1 = $conn->seedRole(['id' => 1, 'code' => 'r1', 'name' => '角色1', 'data_scope' => 2, 'status' => 1]);
        $r2 = $conn->seedRole(['id' => 2, 'code' => 'r2', 'name' => '角色2', 'data_scope' => 4, 'status' => 0]);
        UserRoleTable::replaceForUser(10, [$r1, $r2]);
        UserRoleTable::replaceForUser(20, [$r1]);

        $api = new RoleApi(new RoleService());

        $conn->executedSql = [];
        expect($api->findByIds([]))->toBe([])
            ->and($api->findRoleSummariesByUserIds([]))->toBe([])
            ->and($conn->executedSql)->toBe([]);

        $byIds = $api->findByIds([$r1, $r1, $r2, 999]);
        expect(array_keys($byIds))->toBe([$r1, $r2])
            ->and($conn->executedSql)->toHaveCount(1);

        $conn->executedSql = [];
        $byUsers = $api->findRoleSummariesByUserIds([10, 20, 99]);
        expect($byUsers[10])->toHaveCount(2)
            ->and($byUsers[20])->toHaveCount(1)
            ->and(isset($byUsers[99]))->toBeFalse()
            // 仅 2 次批量查询（一次查 sys_user_role，一次查 sys_role），与用户数量无关防 N+1
            ->and($conn->executedSql)->toHaveCount(2);
    } finally {
        Context::destroy();
    }
});
