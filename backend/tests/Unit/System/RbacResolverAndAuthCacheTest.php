<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\ForbiddenException;
use app\module\system\enum\DataScopeType;
use app\module\system\enum\MenuType;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\RbacResolver;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\RoleDeptTable;
use app\module\system\table\RoleMenuTable;
use app\module\system\table\UserRoleTable;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;

test('RbacResolver merges 5-tier data scopes by union, truncates permissions under disabled parent directories, and keeps hidden menu API permissions active', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    try {
        $rootDept = $conn->seedDept(['id' => 1, 'parent_id' => null, 'ancestors' => '/', 'name' => '总公司', 'status' => 1]);
        $rdDept = $conn->seedDept(['id' => 2, 'parent_id' => 1, 'ancestors' => '/1/', 'name' => '研发部', 'status' => 1]);
        $backendDept = $conn->seedDept(['id' => 3, 'parent_id' => 2, 'ancestors' => '/1/2/', 'name' => '后端组', 'status' => 1]);
        $financeDept = $conn->seedDept(['id' => 4, 'parent_id' => 1, 'ancestors' => '/1/', 'name' => '财务部', 'status' => 1]);

        $enabledDir = $conn->seedMenu(['id' => 10, 'parent_id' => null, 'code' => 'sys', 'type' => MenuType::DIRECTORY->value, 'title' => '系统', 'status' => 1, 'visible' => 1]);
        $hiddenPage = $conn->seedMenu(['id' => 11, 'parent_id' => 10, 'code' => 'sys.users', 'type' => MenuType::MENU->value, 'title' => '用户', 'route_path' => '/system/users', 'permission_code' => 'system:user:list', 'status' => 1, 'visible' => 0]);
        $btnCreate = $conn->seedMenu(['id' => 12, 'parent_id' => 11, 'code' => 'sys.users.create', 'type' => MenuType::BUTTON->value, 'title' => '新建', 'permission_code' => 'system:user:create', 'status' => 1, 'visible' => 0]);

        $disabledDir = $conn->seedMenu(['id' => 20, 'parent_id' => null, 'code' => 'disabled.dir', 'type' => MenuType::DIRECTORY->value, 'title' => '停用目录', 'status' => 0, 'visible' => 1]);
        $childUnderDisabled = $conn->seedMenu(['id' => 21, 'parent_id' => 20, 'code' => 'disabled.page', 'type' => MenuType::MENU->value, 'title' => '停用下页面', 'route_path' => '/disabled', 'permission_code' => 'system:dept:list', 'status' => 1, 'visible' => 1]);

        $userId = $conn->seedUser(['id' => 100, 'username' => 'mgr', 'dept_id' => $rdDept, 'status' => 1, 'is_super_admin' => 0]);

        // 角色 1：本部门及以下（2 -> [2, 3]）+ 授权 11/12/21
        $roleDeptAndChild = $conn->seedRole(['id' => 1, 'code' => 'rd_mgr', 'name' => '研发主管', 'data_scope' => DataScopeType::DEPT_AND_CHILD->value, 'status' => 1]);
        RoleMenuTable::replaceForRole($roleDeptAndChild, [$hiddenPage, $btnCreate, $childUnderDisabled]);

        // 角色 2：自定义部门（[4]）
        $roleCustom = $conn->seedRole(['id' => 2, 'code' => 'fin_auditor', 'name' => '财务协作', 'data_scope' => DataScopeType::CUSTOM->value, 'status' => 1]);
        RoleDeptTable::replaceForRole($roleCustom, [$financeDept]);

        // 角色 3：禁用态 ALL 角色（必须被忽略！）
        $disabledAllRole = $conn->seedRole(['id' => 3, 'code' => 'disabled_all', 'name' => '停用全局', 'data_scope' => DataScopeType::ALL->value, 'status' => 0]);

        UserRoleTable::replaceForUser($userId, [$roleDeptAndChild, $roleCustom, $disabledAllRole]);

        $resolver = new RbacResolver();
        $resolved = $resolver->resolveForUser($userId, false, $rdDept);

        // visible=0 不影响接口权限；但父目录 disabledDir 禁用时其子菜单 system:dept:list 权限被截断！
        expect($resolved['permissions'])->toBe(['system:user:create', 'system:user:list'])
            // 并集：[2, 3] U [4] = [2, 3, 4]；禁用 ALL 角色不生效
            ->and($resolved['data_scope'])->toBe([
                'all' => false,
                'self_only' => false,
                'dept_ids' => [$rdDept, $backendDept, $financeDept],
            ]);

        // 仅本人角色或无部门的 DEPT_ONLY -> 退化为 self_only = true
        $userNoDept = $conn->seedUser(['id' => 101, 'username' => 'solo', 'dept_id' => null, 'status' => 1, 'is_super_admin' => 0]);
        $selfRole = $conn->seedRole(['id' => 4, 'code' => 'self_only', 'name' => '仅本人', 'data_scope' => DataScopeType::SELF->value, 'status' => 1]);
        UserRoleTable::replaceForUser($userNoDept, [$selfRole]);
        $selfResolved = $resolver->resolveForUser($userNoDept, false, null);
        expect($selfResolved['data_scope'])->toBe([
            'all' => false,
            'self_only' => true,
            'dept_ids' => [],
        ]);
    } finally {
        Context::destroy();
    }
});

test('RedisTokenAuthenticator immediately recomputes permissions and data_scope without kicking user when global rbac_version bumps', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    $redis = new InMemoryRedisConnection(1700000000);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    try {
        $deptId = $conn->seedDept(['id' => 1, 'parent_id' => null, 'ancestors' => '/', 'name' => '总公司', 'status' => 1]);
        $dirId = $conn->seedMenu(['id' => 1, 'parent_id' => null, 'code' => 'system', 'type' => MenuType::DIRECTORY->value, 'title' => '系统管理', 'status' => 1, 'visible' => 1]);
        $usersMenu = $conn->seedMenu(['id' => 2, 'parent_id' => 1, 'code' => 'system.users', 'type' => MenuType::MENU->value, 'title' => '管理员', 'route_path' => '/system/users', 'permission_code' => 'system:user:list', 'status' => 1, 'visible' => 1]);
        $createBtn = $conn->seedMenu(['id' => 3, 'parent_id' => 2, 'code' => 'system.users.create', 'type' => MenuType::BUTTON->value, 'title' => '新建', 'permission_code' => 'system:user:create', 'status' => 1, 'visible' => 0]);

        $roleId = $conn->seedRole(['id' => 10, 'code' => 'operator', 'name' => '运营', 'data_scope' => DataScopeType::DEPT_ONLY->value, 'status' => 1]);
        RoleMenuTable::replaceForRole($roleId, [$usersMenu, $createBtn]);

        $userId = $conn->seedUser([
            'id' => 5,
            'username' => 'op_user',
            'password_hash' => password_hash('StrongPass123!', PASSWORD_DEFAULT),
            'nickname' => '运营',
            'dept_id' => $deptId,
            'status' => 1,
            'is_super_admin' => 0,
            'session_version' => 1,
        ]);
        UserRoleTable::replaceForUser($userId, [$roleId]);

        $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
        $authService = new AuthService($store, new LoginRateLimiter($redis), new EventBus());
        $authenticator = new RedisTokenAuthenticator($store);

        // 1. 登录后携带真实 permissions、data_scope 与按权限裁剪后的多级导航 menus
        $login = $authService->login('op_user', 'StrongPass123!', '127.0.0.1', 'Pest');
        expect($login['user']['permissions'])->toBe(['system:user:create', 'system:user:list'])
            ->and($login['user']['data_scope'])->toBe(['all' => false, 'self_only' => false, 'dept_ids' => [$deptId]])
            ->and($login['user']['menus'])->toHaveCount(1)
            ->and($login['user']['menus'][0]['children'][0]['code'])->toBe('system.users');

        $token = $login['access_token'];
        $req = new Request("GET /api/v1/auth/me HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$token}\r\n\r\n");

        $ctx1 = $authenticator->authenticate($req);
        expect($ctx1->hasPermission('system:user:create'))->toBeTrue();

        // 2. 撤回 createBtn 权限并递增全局 rbac_version（不清理 Redis ctx 缓存，也不踢下线）
        RoleMenuTable::replaceForRole($roleId, [$usersMenu]);
        RbacMetaTable::bumpVersion();

        // 3. 在线会话无需重新登录，下一次鉴权毫秒级检测到 rbac_version 过期并重算生效
        $ctx2 = $authenticator->authenticate($req);
        expect($ctx2->hasPermission('system:user:list'))->toBeTrue()
            ->and($ctx2->hasPermission('system:user:create'))->toBeFalse();

        // 4. 模拟回源重算后回写 ctx 缓存（setex）瞬时失败：仍必须放行本次已权威算出的最新权限上下文
        RbacMetaTable::bumpVersion();
        $redis->failingOperations = ['setex'];
        try {
            $ctx3 = $authenticator->authenticate($req);
            expect($ctx3->hasPermission('system:user:list'))->toBeTrue()
                ->and($ctx3->hasPermission('system:user:create'))->toBeFalse();
        } finally {
            $redis->failingOperations = [];
        }
    } finally {
        Context::destroy();
    }
});

test('RbacResolver::assertActorCoversRoleGrant blocks privilege escalation by non-super-admins including DEPT_ONLY -> DEPT_AND_CHILD', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    try {
        // 研发部(2) 下有子部门后端组(3)
        $conn->seedDept(['id' => 1, 'parent_id' => null, 'ancestors' => '/', 'name' => '总公司', 'status' => 1]);
        $conn->seedDept(['id' => 2, 'parent_id' => 1, 'ancestors' => '/1/', 'name' => '研发部', 'status' => 1]);
        $conn->seedDept(['id' => 3, 'parent_id' => 2, 'ancestors' => '/1/2/', 'name' => '后端组', 'status' => 1]);

        $super = new AuthContext(1, [], ['all' => true], true);
        // 仅持有 DEPT_ONLY(研发部 2)，不含子部门 3
        $deptOnlyMgr = new AuthContext(2, ['system:role:create', 'system:user:list'], ['all' => false, 'self_only' => false, 'dept_ids' => [2]], false);
        // 持有完整子树 [2, 3]
        $deptAndChildMgr = new AuthContext(4, ['system:role:create', 'system:user:list'], ['all' => false, 'self_only' => false, 'dept_ids' => [2, 3]], false);
        $selfMgr = new AuthContext(3, ['system:role:create'], ['all' => false, 'self_only' => true, 'dept_ids' => []], false);

        // 超管无限制
        RbacResolver::assertActorCoversRoleGrant($super, ['system:user:delete'], DataScopeType::ALL->value, []);
        // 子树闭合的部门主管可授予 DEPT_AND_CHILD 及自身子集 CUSTOM
        RbacResolver::assertActorCoversRoleGrant($deptAndChildMgr, ['system:user:list'], DataScopeType::DEPT_AND_CHILD->value, []);
        RbacResolver::assertActorCoversRoleGrant($deptAndChildMgr, ['system:user:list'], DataScopeType::DEPT_AND_CHILD->value, [], 2);
        RbacResolver::assertActorCoversRoleGrant($deptAndChildMgr, ['system:user:list'], DataScopeType::CUSTOM->value, [2, 3]);

        // 仅持有 DEPT_ONLY([2]) 尝试创建或向研发部员工授予 DEPT_AND_CHILD（展开为 [2, 3]）-> 403！
        expect(static fn() => RbacResolver::assertActorCoversRoleGrant($deptOnlyMgr, ['system:user:list'], DataScopeType::DEPT_AND_CHILD->value, []))
            ->toThrow(ForbiddenException::class);
        expect(static fn() => RbacResolver::assertActorCoversRoleGrant($deptOnlyMgr, ['system:user:list'], DataScopeType::DEPT_AND_CHILD->value, [], 2))
            ->toThrow(ForbiddenException::class);
        // DEPT_ONLY([2]) 仅可授予 DEPT_ONLY 给部门 2 员工，不可给部门 3 员工
        RbacResolver::assertActorCoversRoleGrant($deptOnlyMgr, ['system:user:list'], DataScopeType::DEPT_ONLY->value, [], 2);
        expect(static fn() => RbacResolver::assertActorCoversRoleGrant($deptOnlyMgr, ['system:user:list'], DataScopeType::DEPT_ONLY->value, [], 3))
            ->toThrow(ForbiddenException::class);

        // 授予自身未持有的权限码 -> 403
        expect(static fn() => RbacResolver::assertActorCoversRoleGrant($deptAndChildMgr, ['system:user:delete'], DataScopeType::SELF->value, []))
            ->toThrow(ForbiddenException::class);
        // 非 ALL 授予 ALL 数据范围 -> 403
        expect(static fn() => RbacResolver::assertActorCoversRoleGrant($deptAndChildMgr, ['system:user:list'], DataScopeType::ALL->value, []))
            ->toThrow(ForbiddenException::class);
        // 非 ALL 在 CUSTOM 中越出自身授权部门 -> 403
        expect(static fn() => RbacResolver::assertActorCoversRoleGrant($deptAndChildMgr, ['system:user:list'], DataScopeType::CUSTOM->value, [2, 99]))
            ->toThrow(ForbiddenException::class);
        // SELF-only 管理员尝试授予部门级数据范围 -> 403
        expect(static fn() => RbacResolver::assertActorCoversRoleGrant($selfMgr, ['system:role:create'], DataScopeType::DEPT_ONLY->value, []))
            ->toThrow(ForbiddenException::class);
    } finally {
        Context::destroy();
    }
});
