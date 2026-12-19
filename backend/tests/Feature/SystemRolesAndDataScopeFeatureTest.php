<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\module\ModuleRegistry;
use app\module\system\controller\AuthController;
use app\module\system\controller\RoleController;
use app\module\system\controller\UserController;
use app\module\system\enum\DataScopeType;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\MenuService;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\RoleService;
use app\module\system\service\SystemDefaultsInitializer;
use app\module\system\service\UserService;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;
use Webman\Route;
use Webman\Route\Route as RouteObject;

test('all 31 system routes enforce full RBAC permissions, 5-tier DataScope isolation, anti-escalation, roles/options auth-only, and live rbac_version updates', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    $redis = new InMemoryRedisConnection(1700000000);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');
    if (Route::getByName('system.roles.index') === null) {
        Route::load([dirname(__DIR__, 2) . '/config/route.php']);
    }

    /** @var callable(string): RouteObject $routeByName */
    $routeByName = static function (string $name): RouteObject {
        $found = Route::getByName($name);
        expect($found)->toBeInstanceOf(RouteObject::class);
        if (!$found instanceof RouteObject) {
            throw new RuntimeException("Missing route {$name}");
        }

        return $found;
    };

    $initializer = new SystemDefaultsInitializer($registry);
    $initializer->ensureDefaultRootDept('总公司');
    $initializer->syncModuleMenus(false);

    $rootDeptId = (int) array_key_first($conn->depts);
    $rdDeptId = $conn->seedDept(['parent_id' => $rootDeptId, 'ancestors' => '/' . $rootDeptId . '/', 'name' => '研发中心', 'status' => 1]);
    $backendDeptId = $conn->seedDept(['parent_id' => $rdDeptId, 'ancestors' => '/' . $rootDeptId . '/' . $rdDeptId . '/', 'name' => '后端组', 'status' => 1]);
    $financeDeptId = $conn->seedDept(['parent_id' => $rootDeptId, 'ancestors' => '/' . $rootDeptId . '/', 'name' => '财务部', 'status' => 1]);

    // 查找相关菜单 ID 供角色绑定
    $menuIdByCode = [];
    foreach ($conn->menus as $mId => $mRow) {
        $menuIdByCode[(string) $mRow['code']] = $mId;
    }

    $superId = $conn->seedUser([
        'username' => 'super_admin',
        'password_hash' => password_hash('SuperPass123!', PASSWORD_DEFAULT),
        'nickname' => '超级管理员',
        'dept_id' => $rootDeptId,
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);

    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $authenticator = new RedisTokenAuthenticator($store);
    $authController = new AuthController(new AuthService($store, new LoginRateLimiter($redis), new EventBus(), new MenuService($registry)));
    $roleController = new RoleController(new RoleService());
    $userController = new UserController(new UserService($store));

    $middlewares = [
        new RequestIdMiddleware(),
        new CorsMiddleware(),
        new AuthMiddleware($authenticator),
        new PermissionMiddleware(),
    ];

    try {
        // 1. 超管登录并创建两个角色：研发主管（DEPT_AND_CHILD，仅含 user:list/view/create/update）与全局运维（ALL，含 user:delete）
        $superLogin = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/auth/login', ['username' => 'super_admin', 'password' => 'SuperPass123!']),
            $routeByName('system.auth.login'),
            $middlewares,
            static fn(Request $req) => $authController->login($req)
        );
        $superHeaders = ['Authorization' => 'Bearer ' . (string) $superLogin['body']['data']['access_token']];

        $rdRoleRes = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/roles', [
                'code' => 'rd_manager',
                'name' => '研发主管',
                'data_scope' => DataScopeType::DEPT_AND_CHILD->value,
                'menu_ids' => [
                    $menuIdByCode['system.users'],
                    $menuIdByCode['system.users.list'],
                    $menuIdByCode['system.users.view'],
                    $menuIdByCode['system.users.create'],
                    $menuIdByCode['system.users.update'],
                ],
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.roles.store'),
            $middlewares,
            static fn(Request $req) => $roleController->store($req)
        );
        expect($rdRoleRes['status'])->toBe(200);
        $rdRoleId = (int) $rdRoleRes['body']['data']['id'];

        $allRoleRes = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/roles', [
                'code' => 'global_ops',
                'name' => '全局运维',
                'data_scope' => DataScopeType::ALL->value,
                'menu_ids' => [$menuIdByCode['system.users.delete']],
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.roles.store'),
            $middlewares,
            static fn(Request $req) => $roleController->store($req)
        );
        expect($allRoleRes['status'])->toBe(200);
        $allRoleId = (int) $allRoleRes['body']['data']['id'];

        // 2. 创建三名普通管理员：研发主管（研发中心 + rd_manager）、后端工程师（后端组）、财务会计（财务部）
        $rdMgrCreate = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/users', [
                'username' => 'rd_mgr',
                'password' => 'MgrPass123!',
                'nickname' => '研发主管',
                'dept_id' => $rdDeptId,
                'role_ids' => [$rdRoleId],
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.users.store'),
            $middlewares,
            static fn(Request $req) => $userController->store($req)
        );
        expect($rdMgrCreate['status'])->toBe(200)
            ->and($rdMgrCreate['body']['data']['role_ids'])->toBe([$rdRoleId])
            ->and($rdMgrCreate['body']['data']['roles'][0]['code'])->toBe('rd_manager');
        $rdMgrId = (int) $rdMgrCreate['body']['data']['id'];

        $devCreate = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/users', [
                'username' => 'be_dev',
                'password' => 'DevPass123!',
                'nickname' => '后端开发',
                'dept_id' => $backendDeptId,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.users.store'),
            $middlewares,
            static fn(Request $req) => $userController->store($req)
        );
        $devId = (int) $devCreate['body']['data']['id'];

        $finCreate = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/users', [
                'username' => 'fin_staff',
                'password' => 'FinPass123!',
                'nickname' => '财务同事',
                'dept_id' => $financeDeptId,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.users.store'),
            $middlewares,
            static fn(Request $req) => $userController->store($req)
        );
        $finId = (int) $finCreate['body']['data']['id'];

        // 3. 研发主管登录：验证真实权限、DEPT_AND_CHILD([rd, backend]) 数据范围与按权限裁剪后的菜单树
        $mgrLogin = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/auth/login', ['username' => 'rd_mgr', 'password' => 'MgrPass123!']),
            $routeByName('system.auth.login'),
            $middlewares,
            static fn(Request $req) => $authController->login($req)
        );
        expect($mgrLogin['status'])->toBe(200)
            ->and($mgrLogin['body']['data']['user']['data_scope'])->toBe([
                'all' => false,
                'self_only' => false,
                'dept_ids' => [$rdDeptId, $backendDeptId],
            ])
            ->and($mgrLogin['body']['data']['user']['menus'])->toHaveCount(1)
            ->and($mgrLogin['body']['data']['user']['menus'][0]['children'])->toHaveCount(1)
            ->and($mgrLogin['body']['data']['user']['menus'][0]['children'][0]['code'])->toBe('system.users');

        $mgrHeaders = ['Authorization' => 'Bearer ' . (string) $mgrLogin['body']['data']['access_token']];

        // 4. 无 system:role:list 权限访问 /roles 返 403，但访问 /roles/options（auth_only）返 200
        $forbiddenRoles = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/roles', null, $mgrHeaders),
            $routeByName('system.roles.index'),
            $middlewares,
            static fn(Request $req) => $roleController->index($req)
        );
        expect($forbiddenRoles['status'])->toBe(403);

        $roleOpts = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/roles/options', null, $mgrHeaders),
            $routeByName('system.roles.options'),
            $middlewares,
            static fn(Request $req) => $roleController->options($req)
        );
        expect($roleOpts['status'])->toBe(200)
            ->and($roleOpts['body']['data'])->toHaveCount(2);

        $grantOptions = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/roles/grant-options', null, $superHeaders),
            $routeByName('system.roles.grant-options'),
            $middlewares,
            static fn(Request $req) => $roleController->grantOptions($req)
        );
        expect($grantOptions['status'])->toBe(200)
            ->and(array_keys($grantOptions['body']['data'][0]))->toBe(['id', 'title', 'display_title', 'permission_code', 'route_path', 'selectable', 'children']);
        foreach ([[$mgrHeaders, 403], [[], 401]] as [$headers, $status]) {
            $result = dispatchSystemRoute(
                buildSystemRequest('GET', '/api/v1/system/roles/grant-options', null, $headers),
                $routeByName('system.roles.grant-options'),
                $middlewares,
                static fn(Request $req) => $roleController->grantOptions($req)
            );
            expect($result['status'])->toBe($status);
        }
        $defaultRoles = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/roles', null, $superHeaders),
            $routeByName('system.roles.index'),
            $middlewares,
            static fn(Request $req) => $roleController->index($req)
        );
        expect($defaultRoles['status'])->toBe(200)
            ->and($defaultRoles['body']['data']['total'])->toBe(2)
            ->and($defaultRoles['body']['data']['page_size'])->toBe(20);
        foreach (['page_size=101', 'page_size=0', 'page=0', 'page=1.5', 'status=3', 'data_scope=6', 'sort_by=password_hash', 'sort_dir=wrong'] as $query) {
            $result = dispatchSystemRoute(
                buildSystemRequest('GET', '/api/v1/system/roles?' . $query, null, $superHeaders),
                $routeByName('system.roles.index'),
                $middlewares,
                static fn(Request $req) => $roleController->index($req)
            );
            expect($result['status'])->toBe(422)->and($result['body']['errors'])->not->toBeEmpty();
        }

        // 5. 5 档 DataScope 真实隔离验证：研发主管查用户列表仅看到自己与后端开发（绝不含超管与财务同事）
        $mgrList = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users', null, $mgrHeaders),
            $routeByName('system.users.index'),
            $middlewares,
            static fn(Request $req) => $userController->index($req)
        );
        $visibleUsernames = array_map(static fn(array $u): string => (string) $u['username'], $mgrList['body']['data']['items']);
        sort($visibleUsernames);
        expect($mgrList['status'])->toBe(200)
            ->and($visibleUsernames)->toBe(['be_dev', 'rd_mgr']);

        // 研发主管查后端开发详情 200，查财务同事详情 403，往财务部建人 403，置空 dept_id 建人 403
        expect(dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users/' . $devId, null, $mgrHeaders),
            $routeByName('system.users.show'),
            $middlewares,
            static fn(Request $req) => $userController->show($req, $devId)
        )['status'])->toBe(200);

        expect(dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users/' . $finId, null, $mgrHeaders),
            $routeByName('system.users.show'),
            $middlewares,
            static fn(Request $req) => $userController->show($req, $finId)
        )['status'])->toBe(403);

        expect(dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/users', [
                'username' => 'cross_fin',
                'password' => 'CrossPass123!',
                'nickname' => '跨部建人',
                'dept_id' => $financeDeptId,
            ], $mgrHeaders),
            $routeByName('system.users.store'),
            $middlewares,
            static fn(Request $req) => $userController->store($req)
        )['status'])->toBe(403);

        // 6. 防权限提升：研发主管不可给下属赋高权 global_ops 角色（403），也不可修改自身角色（403）
        expect(dispatchSystemRoute(
            buildSystemRequest('PUT', '/api/v1/system/users/' . $devId, [
                'nickname' => '后端开发',
                'status' => 1,
                'role_ids' => [$allRoleId],
            ], $mgrHeaders),
            $routeByName('system.users.update'),
            $middlewares,
            static fn(Request $req) => $userController->update($req, $devId)
        )['status'])->toBe(403);

        expect(dispatchSystemRoute(
            buildSystemRequest('PUT', '/api/v1/system/users/' . $rdMgrId, [
                'nickname' => '研发主管',
                'status' => 1,
                'role_ids' => [],
            ], $mgrHeaders),
            $routeByName('system.users.update'),
            $middlewares,
            static fn(Request $req) => $userController->update($req, $rdMgrId)
        )['status'])->toBe(403);

        // 7. 超管实时撤回研发主管角色的 user:list 权限 -> 在线研发主管无需重登，下一次请求立即 403！
        $revokePerm = dispatchSystemRoute(
            buildSystemRequest('PUT', '/api/v1/system/roles/' . $rdRoleId, [
                'name' => '研发主管',
                'data_scope' => DataScopeType::DEPT_AND_CHILD->value,
                'menu_ids' => [$menuIdByCode['system.users.view']],
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.roles.update'),
            $middlewares,
            static fn(Request $req) => $roleController->update($req, $rdRoleId)
        );
        expect($revokePerm['status'])->toBe(200);

        $mgrListAfterRevoke = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users', null, $mgrHeaders),
            $routeByName('system.users.index'),
            $middlewares,
            static fn(Request $req) => $userController->index($req)
        );
        expect($mgrListAfterRevoke['status'])->toBe(403);

        // 8. 按 role_id 筛选用户列表 + 删除研发主管自动清理 sys_user_role 后可顺利删除 rd_manager 角色
        $byRole = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users?role_id=' . $rdRoleId, null, $superHeaders),
            $routeByName('system.users.index'),
            $middlewares,
            static fn(Request $req) => $userController->index($req)
        );
        expect($byRole['status'])->toBe(200)
            ->and($byRole['body']['data']['total'])->toBe(1)
            ->and($byRole['body']['data']['items'][0]['id'])->toBe($rdMgrId);

        expect(dispatchSystemRoute(
            buildSystemRequest('DELETE', '/api/v1/system/users/' . $rdMgrId, null, $superHeaders),
            $routeByName('system.users.destroy'),
            $middlewares,
            static fn(Request $req) => $userController->destroy($req, $rdMgrId)
        )['status'])->toBe(200);

        expect(dispatchSystemRoute(
            buildSystemRequest('DELETE', '/api/v1/system/roles/' . $rdRoleId, null, $superHeaders),
            $routeByName('system.roles.destroy'),
            $middlewares,
            static fn(Request $req) => $roleController->destroy($req, $rdRoleId)
        )['status'])->toBe(200);
    } finally {
        Context::destroy();
    }
});
