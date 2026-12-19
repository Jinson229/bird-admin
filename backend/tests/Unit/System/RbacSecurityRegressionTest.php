<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\AuthException;
use app\common\exception\ConflictException;
use app\common\exception\ForbiddenException;
use app\common\exception\ServiceUnavailableException;
use app\common\exception\ValidationException;
use app\common\module\ModuleRegistry;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\MenuService;
use app\module\system\service\RbacResolver;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\RoleService;
use app\module\system\service\UserService;
use app\module\system\table\RoleDeptTable;
use app\module\system\table\RoleMenuTable;
use app\module\system\table\UserRoleTable;
use app\module\system\validator\RoleListValidator;
use app\module\system\validator\UserValidator;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;

function withSecurityFixture(callable $run): void
{
    Context::destroy();
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);
    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $conn->seedDept(['id' => 1, 'name' => 'A']);
    $conn->seedDept(['id' => 2, 'name' => 'B']);
    $conn->seedDept(['id' => 3, 'name' => 'B-child', 'parent_id' => 2, 'ancestors' => '/2/']);
    try {
        $run($conn, $store, $redis);
    } finally {
        Context::destroy();
    }
}

test('shared role changes check every bound user including enable and old grants', function (): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn): void {
        $uid = $conn->seedUser(['dept_id' => 2]);
        $rid = $conn->seedRole(['code' => 'shared', 'name' => 'Shared', 'data_scope' => 4]);
        UserRoleTable::replaceForUser($uid, [$rid]);
        $actor = new AuthContext(99, [], ['dept_ids' => [1]], false);
        $service = new RoleService();
        foreach ([2, 3] as $scope) {
            expect(static fn() => $service->update($actor, $rid, ['name' => 'Changed', 'data_scope' => $scope, 'status' => 1]))
                ->toThrow(ForbiddenException::class);
            expect($conn->roles[$rid]['data_scope'])->toBe(4)
                ->and($conn->rbacMeta[1]['rbac_version'])->toBe(1);
        }
        $conn->roles[$rid]['status'] = 0;
        $conn->roles[$rid]['data_scope'] = 3;
        expect(static fn() => $service->update($actor, $rid, ['name' => 'Enable', 'data_scope' => 3, 'status' => 1]))
            ->toThrow(ForbiddenException::class);
        expect(static fn() => $service->update($actor, $rid, ['name' => 'Downgrade', 'data_scope' => 4, 'status' => 0]))
            ->toThrow(ForbiddenException::class);
        $covering = new AuthContext(99, [], ['dept_ids' => [2, 3]], false);
        expect($service->update($covering, $rid, ['name' => 'Covered', 'data_scope' => 2, 'status' => 1])['data_scope'])->toBe(2);
    });
});

test('moving self or another user rechecks retained enabled roles even when role_ids are omitted', function (bool $self): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn, RedisSessionStore $store) use ($self): void {
        $uid = $conn->seedUser(['dept_id' => 1]);
        $rid = $conn->seedRole(['data_scope' => 2]);
        $custom = $conn->seedRole(['code' => 'custom_b', 'data_scope' => 5]);
        RoleDeptTable::replaceForRole($custom, [2]);
        UserRoleTable::replaceForUser($uid, [$rid, $custom]);
        $actor = new AuthContext($self ? $uid : 99, [], ['dept_ids' => [1, 2]], false);
        $service = new UserService($store);
        foreach ([[], ['role_ids' => [$rid, $custom]]] as $roles) {
            $input = UserValidator::validateUpdate(['nickname' => 'Moved', 'status' => 1, 'dept_id' => 2, ...$roles]);
            expect(static fn() => $service->update($actor, $uid, $input))->toThrow(ForbiddenException::class);
            expect($conn->rows[$uid]['dept_id'])->toBe(1);
        }
        $actor = new AuthContext($self ? $uid : 99, [], ['dept_ids' => [1, 2, 3]], false);
        $input = UserValidator::validateUpdate(['nickname' => 'Moved', 'status' => 1, 'dept_id' => 2]);
        expect($service->update($actor, $uid, $input)['dept_id'])->toBe(2);
    });
})->with([true, false]);

test('sensitive operations cannot control a higher privilege ordinary account', function (string $operation): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn, RedisSessionStore $store) use ($operation): void {
        $uid = $conn->seedUser(['dept_id' => 1]);
        $menu = $conn->seedMenu(['type' => 2, 'permission_code' => 'system:user:delete']);
        $rid = $conn->seedRole(['data_scope' => 1]);
        RoleMenuTable::replaceForRole($rid, [$menu]);
        UserRoleTable::replaceForUser($uid, [$rid]);
        $actor = new AuthContext(99, ['system:user:reset-password'], ['dept_ids' => [1]], false);
        $service = new UserService($store);
        $before = $conn->rows[$uid];
        $attempt = static function () use ($operation, $service, $actor, $uid): void {
            match ($operation) {
                'reset' => $service->resetPassword($actor, $uid, 'NewPassword123!'),
                'kick' => $service->kick($actor, $uid),
                'delete' => $service->delete($actor, $uid),
                'status' => $service->update($actor, $uid, UserValidator::validateUpdate(['nickname' => 'Disabled', 'status' => 0])),
                'roles' => $service->update($actor, $uid, UserValidator::validateUpdate(['nickname' => 'Removed', 'status' => 1, 'role_ids' => []])),
            };
        };
        expect($attempt)->toThrow(ForbiddenException::class);
        expect($conn->rows[$uid])->toBe($before)->and(UserRoleTable::findRoleIdsByUserId($uid))->toBe([$rid]);
    });
})->with(['reset', 'kick', 'delete', 'status', 'roles']);

test('reset and kick use the locked current department and reject unprobed role bindings', function (string $operation): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn, RedisSessionStore $store) use ($operation): void {
        $uid = $conn->seedUser(['dept_id' => 1]);
        $actor = new AuthContext(99, [], ['dept_ids' => [1]], false);
        $conn->beforeSelectHook = static function (string $sql) use ($conn, $uid): void {
            if (str_contains($sql, 'from `sys_user`') && str_contains($sql, 'for update')) {
                $conn->beforeSelectHook = null;
                $conn->rows[$uid]['dept_id'] = 2;
            }
        };
        $service = new UserService($store);
        $attempt = static function () use ($operation, $service, $actor, $uid): void {
            if ($operation === 'reset') {
                $service->resetPassword($actor, $uid, 'NewPassword123!');
            } else {
                $service->kick($actor, $uid);
            }
        };
        expect($attempt)->toThrow(ForbiddenException::class);
        expect($conn->rows[$uid]['session_version'])->toBe(1);
        $rid = $conn->seedRole(['data_scope' => 4]);
        $conn->beforeSelectHook = static function (string $sql) use ($conn, $uid, $rid): void {
            if (str_contains($sql, 'from `sys_user`') && str_contains($sql, 'for update')) {
                $conn->beforeSelectHook = null;
                $conn->userRoles[] = ['user_id' => $uid, 'role_id' => $rid];
            }
        };
        expect($attempt)->toThrow(ConflictException::class);
        // 本人可强退或重置自身密码，接口权限由路由中间件负责。
        $self = new AuthContext($uid, [], ['self_only' => true], false);
        $service->kick($self, $uid);
        expect($conn->rows[$uid]['session_version'])->toBe(2);
    });
})->with(['reset', 'kick']);

test('auth login and me retry mixed RBAC reads before caching and returning', function (string $mode): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn, RedisSessionStore $store, InMemoryRedisConnection $redis) use ($mode): void {
        $uid = $conn->seedUser(['username' => 'mixed', 'dept_id' => 1, 'password_hash' => password_hash('StrongPass123!', PASSWORD_DEFAULT)]);
        $p = $conn->seedMenu(['code' => 'p', 'type' => 2, 'route_path' => '/p', 'permission_code' => 'test:item:read']);
        $q = $conn->seedMenu(['code' => 'q', 'type' => 2, 'route_path' => '/q', 'permission_code' => 'test:secret:read']);
        $rid = $conn->seedRole(['data_scope' => 1]);
        RoleMenuTable::replaceForRole($rid, [$p]);
        UserRoleTable::replaceForUser($uid, [$rid]);
        $conn->beforeSelectHook = static function (string $sql) use ($conn, $rid, $q): void {
            if (str_contains($sql, 'from `sys_role_menu`')) {
                $conn->beforeSelectHook = null;
                $conn->roles[$rid]['data_scope'] = 4;
                $conn->roleMenus = [['role_id' => $rid, 'menu_id' => $q]];
                $conn->rbacMeta[1]['rbac_version'] = 2;
            }
        };
        $authService = new AuthService($store, new LoginRateLimiter($redis), new EventBus());
        if ($mode === 'login') {
            $result = $authService->login('mixed', 'StrongPass123!', '127.0.0.1', 'test')['user'];
        } else {
            $token = $store->issueToken($uid, 1, '127.0.0.1', 'test');
            if ($mode === 'auth') {
                $request = new Request("GET / HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer " . $token['token'] . "\r\n\r\n");
                $ctx = (new RedisTokenAuthenticator($store))->authenticate($request);
                $result = ['permissions' => $ctx->permissions(), 'data_scope' => $ctx->dataScope()];
            } else {
                $result = $authService->me(new AuthContext($uid, ['test:item:read'], ['all' => true], false, $token['token_hash']));
                expect(array_column($result['menus'], 'route_path'))->toBe(['/q']);
            }
        }
        expect($result['permissions'])->toBe(['test:secret:read'])
            ->and($result['data_scope'])->toBe(['all' => false, 'self_only' => true, 'dept_ids' => []])
            ->and($store->getUserContext($uid)['rbac_version'])->toBe(2);
    });
})->with(['auth', 'login', 'me']);

test('stable reads retry cached department changes and fail closed on revocation or repeated topology changes', function (): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn, RedisSessionStore $store): void {
        $uid = $conn->seedUser(['dept_id' => 1]);
        $rid = $conn->seedRole(['data_scope' => 3]);
        UserRoleTable::replaceForUser($uid, [$rid]);
        $resolver = new RbacResolver();
        $capture = static fn(array $row, array $ctx): array => $ctx;
        $resolver->withStableUserContext($uid, $capture, $store, 1);
        $conn->beforeSelectHook = static function (string $sql) use ($conn, $uid): void {
            if (str_contains($sql, 'from `sys_user`') && !str_contains($sql, '`username`')) {
                $conn->beforeSelectHook = null;
                $conn->rows[$uid]['dept_id'] = 2;
            }
        };
        expect($resolver->withStableUserContext($uid, $capture, $store, 1)['data_scope']['dept_ids'])->toBe([2]);
        $conn->beforeSelectHook = static function (string $sql) use ($conn, $uid): void {
            if (str_contains($sql, 'from `sys_user`') && !str_contains($sql, '`username`')) {
                $conn->beforeSelectHook = null;
                $conn->rows[$uid]['session_version'] = 2;
            }
        };
        expect(static fn() => $resolver->withStableUserContext($uid, $capture, $store, 1))->toThrow(AuthException::class);
        $reads = 0;
        $conn->beforeSelectHook = static function (string $sql) use ($conn, &$reads): void {
            if (str_contains($sql, 'from `sys_rbac_meta`')) {
                $reads++;
                $conn->rbacMeta[1]['rbac_version']++;
            }
        };
        expect(static fn() => $resolver->withStableUserContext($uid, $capture))->toThrow(ServiceUnavailableException::class);
        expect($reads)->toBe(6)->and($store->getUserContext($uid)['session_version'])->toBe(1);
    });
});

test('login revokes newly issued tokens if authorization remains unstable', function (): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn, RedisSessionStore $store, InMemoryRedisConnection $redis): void {
        $uid = $conn->seedUser(['username' => 'unstable', 'password_hash' => password_hash('StrongPass123!', PASSWORD_DEFAULT)]);
        $conn->beforeSelectHook = static function (string $sql) use ($conn): void {
            if (str_contains($sql, 'from `sys_rbac_meta`')) {
                $conn->rbacMeta[1]['rbac_version']++;
            }
        };
        $auth = new AuthService($store, new LoginRateLimiter($redis), new EventBus());
        expect(static fn() => $auth->login('unstable', 'StrongPass123!', '127.0.0.1', 'test'))
            ->toThrow(ServiceUnavailableException::class);
        expect($redis->command('zrange', [RedisSessionStore::userTokensKey($uid), 0, -1]))->toBe([])
            ->and($store->getUserContext($uid))->toBeNull();
    });
});

test('me retries navigation changes after cached permissions were read', function (): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn, RedisSessionStore $store, InMemoryRedisConnection $redis): void {
        $uid = $conn->seedUser(['dept_id' => 1]);
        $menu = $conn->seedMenu(['type' => 2, 'route_path' => '/system/users', 'permission_code' => 'system:user:list']);
        $role = $conn->seedRole(['data_scope' => 1]);
        RoleMenuTable::replaceForRole($role, [$menu]);
        UserRoleTable::replaceForUser($uid, [$role]);
        (new RbacResolver())->withStableUserContext($uid, static fn(array $row, array $ctx): array => $ctx, $store, 1);
        $token = $store->issueToken($uid, 1, '127.0.0.1', 'test');
        $conn->beforeSelectHook = static function (string $sql) use ($conn, $menu): void {
            if (str_contains($sql, 'from `sys_menu`') && str_contains($sql, '`type` in')) {
                $conn->beforeSelectHook = null;
                $conn->menus[$menu]['status'] = 0;
                $conn->rbacMeta[1]['rbac_version']++;
            }
        };
        $result = (new AuthService($store, new LoginRateLimiter($redis), new EventBus()))
            ->me(new AuthContext($uid, ['system:user:list'], ['all' => true], false, $token['token_hash']));
        expect($result['permissions'])->toBe([])->and($result['menus'])->toBe([])
            ->and($store->getUserContext($uid)['rbac_version'])->toBe(2);
    });
});

test('menu authorization mutations require super admin while display metadata edits remain allowed', function (): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn): void {
        $registry = new ModuleRegistry();
        $registry->loadFromDirectory(dirname(__DIR__, 3) . '/app/module');
        $menu = $conn->seedMenu(['code' => 'users', 'type' => 2, 'title' => 'Users', 'route_path' => '/system/users', 'permission_code' => 'system:user:list']);
        $actor = new AuthContext(99, ['system:menu:update', 'system:user:list'], ['all' => true], false);
        $service = new MenuService($registry);
        $directory = $conn->seedMenu(['code' => 'dir', 'type' => 1]);
        $base = ['title' => 'Edited', 'type' => 2, 'parent_id' => null, 'route_path' => '/system/users', 'permission_code' => 'system:user:list', 'status' => 1];
        expect($service->update($actor, $menu, $base)['title'])->toBe('Edited');
        foreach ([['permission_code' => 'system:user:delete'], ['status' => 0], ['route_path' => '/system/roles'], ['parent_id' => $directory], ['type' => 1, 'route_path' => null, 'permission_code' => null]] as $change) {
            expect(static fn() => $service->update($actor, $menu, [...$base, ...$change]))->toThrow(ForbiddenException::class);
        }
        expect(static fn() => $service->create($actor, ['code' => 'new', ...$base]))->toThrow(ForbiddenException::class);
        expect(static fn() => $service->delete($actor, $menu))->toThrow(ForbiddenException::class);
        expect(static fn() => $service->syncModuleMenus($actor))->toThrow(ForbiddenException::class);
        expect($conn->menus[$menu]['permission_code'])->toBe('system:user:list');
    });
});

test('role options list and omitted null empty grant contracts stay explicit', function (): void {
    withSecurityFixture(static function (InMemoryUserConnection $conn): void {
        $parent = $conn->seedMenu(['type' => 2, 'permission_code' => 'system:menu:list']);
        $allowed = $conn->seedMenu(['code' => 'allowed', 'parent_id' => $parent, 'type' => 3, 'permission_code' => 'system:user:list']);
        $conn->seedMenu(['code' => 'denied', 'parent_id' => $parent, 'type' => 3, 'permission_code' => 'system:user:delete']);
        $actor = new AuthContext(99, ['system:role:create', 'system:user:list'], ['dept_ids' => [1]], false);
        $roles = new RoleService();
        $options = $roles->listGrantOptions($actor);
        expect($options[0]['selectable'])->toBeFalse()->and(array_column($options[0]['children'], 'id'))->toBe([$allowed]);
        expect(array_keys($options[0]))->toBe(['id', 'title', 'display_title', 'permission_code', 'route_path', 'selectable', 'children']);
        expect(static fn() => $roles->listGrantOptions(new AuthContext(99)))->toThrow(ForbiddenException::class);
        $super = new AuthContext(99, [], ['all' => true], true);
        $role = $roles->create($super, ['code' => 'custom_keep', 'name' => 'literal_%', 'data_scope' => 5, 'dept_ids' => [1], 'menu_ids' => [$allowed]]);
        $edit = ['name' => 'literal_%', 'status' => 1, 'data_scope' => 5];
        expect($roles->update($super, $role['id'], $edit)['dept_ids'])->toBe([1]);
        foreach ([null, []] as $empty) {
            expect(static fn() => $roles->update($super, $role['id'], [...$edit, 'dept_ids' => $empty]))->toThrow(ValidationException::class);
            expect($roles->update($super, $role['id'], [...$edit, 'menu_ids' => $empty])['menu_ids'])->toBe([]);
        }
        $conn->seedRole(['code' => 'disabled', 'status' => 0]);
        $conn->seedRole(['code' => 'other', 'name' => 'literal_ab', 'sort' => 0]);
        $filters = RoleListValidator::validateInput(['name' => '_%', 'page_size' => 1]);
        expect($roles->list($filters)['total'])->toBe(1)
            ->and($roles->list($filters)['items'][0]['id'])->toBe($role['id']);
        expect($roles->list(RoleListValidator::validateInput(['name' => 'missing']))['items'])->toBe([]);
        expect(array_column($roles->listEnabledOptions(), 'code'))->not->toContain('disabled');
        $first = $roles->list(RoleListValidator::validateInput(['page_size' => 1]));
        $second = $roles->list(RoleListValidator::validateInput(['page' => 2, 'page_size' => 1]));
        expect($first['items'][0]['id'])->toBeLessThan($second['items'][0]['id']);
    });
});
