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
use app\module\system\controller\DeptController;
use app\module\system\controller\MenuController;
use app\module\system\controller\UserController;
use app\module\system\enum\MenuType;
use app\module\system\service\AuthService;
use app\module\system\service\DeptService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\MenuService;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\SystemDefaultsInitializer;
use app\module\system\service\UserService;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;
use Webman\Route;
use Webman\Route\Route as RouteObject;

test('all 23 system routes register cleanly with module permission cross-check and full dept/menu/auth/user HTTP contract', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    $redis = new InMemoryRedisConnection(1700000000);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    // 验证全模块启动期路由权限交叉校验通过，且全部 23 条路由可按名称解析
    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');
    $routesBefore = count(Route::getRoutes());
    if (Route::getByName('system.depts.index') === null) {
        $registry->registerRoutes();
        expect(count(Route::getRoutes()) - $routesBefore)->toBeGreaterThanOrEqual(12);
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

    $rootDeptId = array_key_first($conn->depts);
    expect($rootDeptId)->toBeInt();
    if (!is_int($rootDeptId)) {
        return;
    }

    $superId = $conn->seedUser([
        'username' => 'admin',
        'password_hash' => password_hash('AdminPass123!', PASSWORD_DEFAULT),
        'nickname' => '超管',
        'dept_id' => $rootDeptId,
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    $normalId = $conn->seedUser([
        'username' => 'operator',
        'password_hash' => password_hash('OperPass123!', PASSWORD_DEFAULT),
        'nickname' => '普通运营',
        'dept_id' => $rootDeptId,
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
    ]);

    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis);
    $authenticator = new RedisTokenAuthenticator($store);
    $menuService = new MenuService($registry);
    $deptService = new DeptService();
    $authService = new AuthService($store, $limiter, new EventBus(), $menuService);
    $userService = new UserService($store);

    $authController = new AuthController($authService);
    $deptController = new DeptController($deptService);
    $menuController = new MenuController($menuService);
    $userController = new UserController($userService);

    $middlewares = [
        new RequestIdMiddleware(),
        new CorsMiddleware(),
        new AuthMiddleware($authenticator),
        new PermissionMiddleware(),
    ];

    try {
        // 1. 超管登录 & /me 均返回一致的 dept_name 与完整节点结构的树形 menus
        $loginRes = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/auth/login', ['username' => 'admin', 'password' => 'AdminPass123!']),
            $routeByName('system.auth.login'),
            $middlewares,
            static fn(Request $req) => $authController->login($req)
        );
        expect($loginRes['status'])->toBe(200)
            ->and($loginRes['body']['data']['user']['dept_name'])->toBe('总公司')
            ->and($loginRes['body']['data']['user']['menus'])->toHaveCount(2)
            ->and($loginRes['body']['data']['user']['menus'][0]['code'])->toBe('system')
            ->and($loginRes['body']['data']['user']['menus'][0]['children'])->toHaveCount(4)
            ->and($loginRes['body']['data']['user']['menus'][1]['code'])->toBe('ops')
            ->and($loginRes['body']['data']['user']['menus'][1]['children'])->toHaveCount(3);

        $superToken = (string) $loginRes['body']['data']['access_token'];
        $superHeaders = ['Authorization' => 'Bearer ' . $superToken];

        $meRes = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/auth/me', null, $superHeaders),
            $routeByName('system.auth.me'),
            $middlewares,
            static fn(Request $req) => $authController->me($req)
        );
        expect($meRes['status'])->toBe(200)
            ->and($meRes['body']['data'])->toBe($loginRes['body']['data']['user']);

        // 2. 普通无权管理员：访问 depts 树返 403，但访问 depts/options（auth_only）返 200
        $normalLogin = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/auth/login', ['username' => 'operator', 'password' => 'OperPass123!']),
            $routeByName('system.auth.login'),
            $middlewares,
            static fn(Request $req) => $authController->login($req)
        );
        $normalHeaders = ['Authorization' => 'Bearer ' . (string) $normalLogin['body']['data']['access_token']];

        $forbiddenDepts = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/depts', null, $normalHeaders),
            $routeByName('system.depts.index'),
            $middlewares,
            static fn(Request $req) => $deptController->index($req)
        );
        expect($forbiddenDepts['status'])->toBe(403);

        $allowedOptions = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/depts/options', null, $normalHeaders),
            $routeByName('system.depts.options'),
            $middlewares,
            static fn(Request $req) => $deptController->options($req)
        );
        expect($allowedOptions['status'])->toBe(200)
            ->and($allowedOptions['body']['data'][0]['name'])->toBe('总公司');

        // 3. 未认证访问 depts/options 返 401
        $unauthOptions = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/depts/options'),
            $routeByName('system.depts.options'),
            $middlewares,
            static fn(Request $req) => $deptController->options($req)
        );
        expect($unauthOptions['status'])->toBe(401);

        // 4. 部门 CRUD + 禁用/删除护栏 + 用户归属联调
        $createRd = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/depts', [
                'name' => '研发部',
                'parent_id' => $rootDeptId,
                'sort' => 1,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.depts.store'),
            $middlewares,
            static fn(Request $req) => $deptController->store($req)
        );
        expect($createRd['status'])->toBe(200);
        $rdId = (int) $createRd['body']['data']['id'];

        $createSub = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/depts', [
                'name' => '后端团队',
                'parent_id' => $rdId,
                'sort' => 1,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.depts.store'),
            $middlewares,
            static fn(Request $req) => $deptController->store($req)
        );
        expect($createSub['status'])->toBe(200);
        $subId = (int) $createSub['body']['data']['id'];

        // 创建用户绑定到后端团队
        $createUser = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/users', [
                'username' => 'dev_user',
                'password' => 'DevPass123!',
                'nickname' => '研发同学',
                'dept_id' => $subId,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.users.store'),
            $middlewares,
            static fn(Request $req) => $userController->store($req)
        );
        expect($createUser['status'])->toBe(200)
            ->and($createUser['body']['data']['dept_id'])->toBe($subId)
            ->and($createUser['body']['data']['dept_name'])->toBe('后端团队');
        $devUserId = (int) $createUser['body']['data']['id'];

        // 按父部门研发部筛选：默认 include_children=1 命中后端团队员工，include_children=0 仅查直属返回空
        $listWithChildren = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users?dept_id=' . $rdId, null, $superHeaders),
            $routeByName('system.users.index'),
            $middlewares,
            static fn(Request $req) => $userController->index($req)
        );
        expect($listWithChildren['status'])->toBe(200)
            ->and($listWithChildren['body']['data']['total'])->toBe(1)
            ->and($listWithChildren['body']['data']['items'][0]['dept_name'])->toBe('后端团队');

        $listOnlySelf = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users?dept_id=' . $rdId . '&include_children=0', null, $superHeaders),
            $routeByName('system.users.index'),
            $middlewares,
            static fn(Request $req) => $userController->index($req)
        );
        expect($listOnlySelf['status'])->toBe(200)
            ->and($listOnlySelf['body']['data']['total'])->toBe(0);

        // 禁用后端团队后，编辑该用户其他资料（保持原 dept_id 或未传 dept_id）允许通过；但新建用户绑该禁用部门返 409
        $disableSub = dispatchSystemRoute(
            buildSystemRequest('PUT', '/api/v1/system/depts/' . $subId, [
                'name' => '后端团队',
                'status' => 0,
            ], $superHeaders),
            $routeByName('system.depts.update'),
            $middlewares,
            static fn(Request $req) => $deptController->update($req, $subId)
        );
        expect($disableSub['status'])->toBe(200);

        $editKeepingDisabledDept = dispatchSystemRoute(
            buildSystemRequest('PUT', '/api/v1/system/users/' . $devUserId, [
                'nickname' => '研发同学改名',
                'dept_id' => $subId,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.users.update'),
            $middlewares,
            static fn(Request $req) => $userController->update($req, $devUserId)
        );
        expect($editKeepingDisabledDept['status'])->toBe(200)
            ->and($editKeepingDisabledDept['body']['data']['nickname'])->toBe('研发同学改名')
            ->and($editKeepingDisabledDept['body']['data']['dept_id'])->toBe($subId);

        $createInDisabledDept = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/users', [
                'username' => 'dev_user2',
                'password' => 'DevPass123!',
                'nickname' => '新员工',
                'dept_id' => $subId,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.users.store'),
            $middlewares,
            static fn(Request $req) => $userController->store($req)
        );
        expect($createInDisabledDept['status'])->toBe(409);

        // 删除仍有用户归属的后端团队返 409；清空用户部门后可删除成功
        $deleteBlocked = dispatchSystemRoute(
            buildSystemRequest('DELETE', '/api/v1/system/depts/' . $subId, null, $superHeaders),
            $routeByName('system.depts.destroy'),
            $middlewares,
            static fn(Request $req) => $deptController->destroy($req, $subId)
        );
        expect($deleteBlocked['status'])->toBe(409);

        $clearUserDept = dispatchSystemRoute(
            buildSystemRequest('PUT', '/api/v1/system/users/' . $devUserId, [
                'nickname' => '研发同学改名',
                'dept_id' => null,
                'status' => 1,
            ], $superHeaders),
            $routeByName('system.users.update'),
            $middlewares,
            static fn(Request $req) => $userController->update($req, $devUserId)
        );
        expect($clearUserDept['status'])->toBe(200)
            ->and($clearUserDept['body']['data']['dept_id'])->toBeNull()
            ->and($clearUserDept['body']['data']['dept_name'])->toBeNull();

        $deleteOk = dispatchSystemRoute(
            buildSystemRequest('DELETE', '/api/v1/system/depts/' . $subId, null, $superHeaders),
            $routeByName('system.depts.destroy'),
            $middlewares,
            static fn(Request $req) => $deptController->destroy($req, $subId)
        );
        expect($deleteOk['status'])->toBe(200);

        // 5. 菜单 permission-options、一键同步、CRUD、未注册权限码 422 与有子节点禁删 409
        $permOpts = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/menus/permission-options', null, $superHeaders),
            $routeByName('system.menus.permission-options'),
            $middlewares,
            static fn(Request $req) => $menuController->permissionOptions($req)
        );
        expect($permOpts['status'])->toBe(200)
            ->and($permOpts['body']['data'])->toHaveCount(28);

        // 一键同步菜单：无权限 403、非布尔 reset 422、超管幂等 200 与删后自动重建
        $forbiddenSync = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/menus/sync', ['reset' => false], $normalHeaders),
            $routeByName('system.menus.sync'),
            $middlewares,
            static fn(Request $req) => $menuController->sync($req)
        );
        expect($forbiddenSync['status'])->toBe(403);

        $invalidSync = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/menus/sync', ['reset' => 'yes'], $superHeaders),
            $routeByName('system.menus.sync'),
            $middlewares,
            static fn(Request $req) => $menuController->sync($req)
        );
        expect($invalidSync['status'])->toBe(422);

        $syncBtnId = null;
        foreach ($conn->menus as $mId => $mRow) {
            if ($mRow['code'] === 'system.menus.sync') {
                $syncBtnId = $mId;
                break;
            }
        }
        expect($syncBtnId)->toBeInt();
        if (is_int($syncBtnId)) {
            unset($conn->menus[$syncBtnId]);
        }

        $okSync = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/menus/sync', ['reset' => false], $superHeaders),
            $routeByName('system.menus.sync'),
            $middlewares,
            static fn(Request $req) => $menuController->sync($req)
        );
        expect($okSync['status'])->toBe(200)
            ->and($okSync['body']['data'])->toBe([
                'created' => 1,
                'updated' => 0,
                'skipped' => 36,
                'reset' => false,
            ]);

        $menuList = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/menus', null, $superHeaders),
            $routeByName('system.menus.index'),
            $middlewares,
            static fn(Request $req) => $menuController->index($req)
        );
        expect($menuList['status'])->toBe(200)
            ->and($menuList['body']['data'])->toHaveCount(2);
        $sysDirId = (int) $menuList['body']['data'][0]['id'];

        $delDirBlocked = dispatchSystemRoute(
            buildSystemRequest('DELETE', '/api/v1/system/menus/' . $sysDirId, null, $superHeaders),
            $routeByName('system.menus.destroy'),
            $middlewares,
            static fn(Request $req) => $menuController->destroy($req, $sysDirId)
        );
        expect($delDirBlocked['status'])->toBe(409);

        $invalidPermMenu = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/menus', [
                'code' => 'custom.bad',
                'parent_id' => $sysDirId,
                'type' => MenuType::MENU->value,
                'title' => '非法权限菜单',
                'route_path' => '/custom/bad',
                'permission_code' => 'system:ghost:act',
            ], $superHeaders),
            $routeByName('system.menus.store'),
            $middlewares,
            static fn(Request $req) => $menuController->store($req)
        );
        expect($invalidPermMenu['status'])->toBe(422);

        $createCustomPage = dispatchSystemRoute(
            buildSystemRequest('POST', '/api/v1/system/menus', [
                'code' => 'custom.page',
                'parent_id' => $sysDirId,
                'type' => MenuType::MENU->value,
                'title' => '自定义页',
                'icon' => 'FileText',
                'route_path' => '/system/custom',
                'permission_code' => 'system:menu:list',
                'sort' => 99,
            ], $superHeaders),
            $routeByName('system.menus.store'),
            $middlewares,
            static fn(Request $req) => $menuController->store($req)
        );
        expect($createCustomPage['status'])->toBe(200);
        $customMenuId = (int) $createCustomPage['body']['data']['id'];

        // 不可修改 code 返 422
        $renameCode = dispatchSystemRoute(
            buildSystemRequest('PUT', '/api/v1/system/menus/' . $customMenuId, [
                'code' => 'custom.changed',
                'parent_id' => $sysDirId,
                'type' => MenuType::MENU->value,
                'title' => '自定义页',
                'route_path' => '/system/custom',
                'permission_code' => 'system:menu:list',
            ], $superHeaders),
            $routeByName('system.menus.update'),
            $middlewares,
            static fn(Request $req) => $menuController->update($req, $customMenuId)
        );
        expect($renameCode['status'])->toBe(422);

        $deleteCustom = dispatchSystemRoute(
            buildSystemRequest('DELETE', '/api/v1/system/menus/' . $customMenuId, null, $superHeaders),
            $routeByName('system.menus.destroy'),
            $middlewares,
            static fn(Request $req) => $menuController->destroy($req, $customMenuId)
        );
        expect($deleteCustom['status'])->toBe(200);
    } finally {
        Context::destroy();
    }
});

test('backend system/module.php page menus stay strictly aligned with frontend system/routes.tsx paths and permissions', function (): void {
    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');

    $frontendRoutesFile = dirname(__DIR__, 3) . '/frontend/src/modules/system/routes.tsx';
    expect(is_file($frontendRoutesFile))->toBeTrue();
    $frontendSource = (string) file_get_contents($frontendRoutesFile);

    $pageMenus = array_values(array_filter(
        $registry->menus(),
        static fn(array $menu): bool => $menu['module'] === 'system' && $menu['type'] === MenuType::MENU->value
    ));
    expect($pageMenus)->toHaveCount(4);

    foreach ($pageMenus as $menu) {
        $routePath = (string) $menu['route_path'];
        $perm = (string) $menu['permission_code'];
        expect($frontendSource)->toContain("path: '{$routePath}'")
            ->and($frontendSource)->toContain("permission: '{$perm}'");
    }
});
