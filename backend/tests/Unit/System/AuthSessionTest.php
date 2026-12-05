<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\AuthException;
use app\common\exception\ServiceUnavailableException;
use app\common\exception\TooManyRequestsException;
use app\common\exception\ValidationException;
use app\module\system\event\AdminLoggedOutEvent;
use app\module\system\event\AdminLoginFailedEvent;
use app\module\system\event\AdminLoginSucceededEvent;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\UserService;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;

final class CollectingAuthEventListener
{
    /** @var list<object> */
    public static array $captured = [];

    public static bool $shouldThrow = false;

    public function onEvent(object $event): void
    {
        self::$captured[] = $event;
        if (self::$shouldThrow) {
            throw new RuntimeException('Audit listener failure');
        }
    }
}

beforeEach(function (): void {
    Context::destroy();
    CollectingAuthEventListener::$captured = [];
    CollectingAuthEventListener::$shouldThrow = false;
});

afterEach(function (): void {
    Context::destroy();
});

test('RedisSessionStore maintains ZSET index across sliding refreshes, prunes expired members, and revokes single or all tokens', function (): void {
    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);

    $devA = $store->issueToken(1, 1, '127.0.0.1', 'UA-A');
    $redis->advanceSeconds(50000);
    $devB = $store->issueToken(1, 1, '127.0.0.2', 'UA-B');

    expect($store->refreshTokenIfNeeded($devA['token_hash'], 1))->toBeTrue()
        ->and($redis->command('ttl', ['bird:' . RedisSessionStore::tokenKey($devA['token_hash'])]))->toBe(86400)
        ->and($redis->command('ttl', ['bird:' . RedisSessionStore::userTokensKey(1)]))->toBe(86460);

    $redis->advanceSeconds(40000);
    expect($store->getTokenPayload($devA['token_hash']))->not->toBeNull()
        ->and($redis->command('exists', ['bird:' . RedisSessionStore::userTokensKey(1)]))->toBe(1);

    $redis->command('zadd', ['bird:' . RedisSessionStore::userTokensKey(1), (float) ($redis->now - 10), 'stale-expired-hash']);
    $store->revokeSingleToken($devB['token_hash'], 1);

    expect($store->getTokenPayload($devB['token_hash']))->toBeNull()
        ->and($store->getTokenPayload($devA['token_hash']))->not->toBeNull()
        ->and($redis->command('zrange', ['bird:' . RedisSessionStore::userTokensKey(1), 0, -1]))->toBe([$devA['token_hash']]);

    $store->putUserContext(1, [
        'status' => 1,
        'is_super_admin' => true,
        'session_version' => 1,
        'dept_id' => null,
        'permissions' => [],
        'data_scope' => ['all' => true],
    ]);
    $store->revokeAllForUser(1);

    expect($store->getTokenPayload($devA['token_hash']))->toBeNull()
        ->and($store->getUserContext(1))->toBeNull()
        ->and($redis->command('exists', ['bird:' . RedisSessionStore::userTokensKey(1)]))->toBe(0);
});

test('LoginRateLimiter enforces separate 15-minute lock starting on 5th failure even at the end of counting window', function (): void {
    $redis = new InMemoryRedisConnection(1700000000);
    $limiter = new LoginRateLimiter($redis, 900, 900, 5);

    for ($i = 1; $i <= 4; $i++) {
        expect($limiter->recordFailure('Admin', '203.0.113.5'))->toBe($i);
    }

    $redis->advanceSeconds(890);
    $limiter->assertNotLocked('admin', '203.0.113.5');

    expect($limiter->recordFailure('ADMIN', '203.0.113.5'))->toBe(5);

    $redis->advanceSeconds(60);
    expect(static fn() => $limiter->assertNotLocked('admin', '203.0.113.5'))
        ->toThrow(TooManyRequestsException::class);

    $redis->advanceSeconds(845);
    $limiter->assertNotLocked('admin', '203.0.113.5');
});

test('AuthService login, authenticator, logout, C1 recovery without manual cache invalidation, and non-blocking events work end-to-end', function (): void {
    $conn = new InMemoryUserConnection();
    $userId = $conn->seedUser([
        'username' => 'superadmin',
        'password_hash' => password_hash('OldPassword#1', PASSWORD_DEFAULT),
        'nickname' => 'Root',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis, 900, 900, 5);

    $bus = new EventBus(8, static fn(string $class): object => new $class());
    $bus->boot([
        AdminLoginSucceededEvent::class => [[CollectingAuthEventListener::class, 'onEvent']],
        AdminLoginFailedEvent::class => [[CollectingAuthEventListener::class, 'onEvent']],
        AdminLoggedOutEvent::class => [[CollectingAuthEventListener::class, 'onEvent']],
    ]);

    $authService = new AuthService($store, $limiter, $bus);
    $authenticator = new RedisTokenAuthenticator($store);

    // 1. 登录成功并验证 login.user 与 /me 契约完全一致
    $loginResult = $authService->login('  SuperAdmin ', 'OldPassword#1', '198.51.100.8', 'PestClient');
    expect($loginResult['token_type'])->toBe('Bearer')
        ->and($loginResult['user']['is_super_admin'])->toBeTrue()
        ->and($loginResult['user']['last_login_at'])->toContain('+08:00')
        ->and(array_key_exists('password_hash', $loginResult['user']))->toBeFalse()
        ->and(CollectingAuthEventListener::$captured)->toHaveCount(1)
        ->and(CollectingAuthEventListener::$captured[0])->toBeInstanceOf(AdminLoginSucceededEvent::class);

    $authReq = new Request("GET /api/v1/auth/me HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$loginResult['access_token']}\r\n\r\n");
    $ctx = $authenticator->authenticate($authReq);
    expect($ctx->userId())->toBe($userId)
        ->and($ctx->isSuperAdmin())->toBeTrue()
        ->and($ctx->tokenHash())->toBe(hash('sha256', $loginResult['access_token']));

    expect($authService->me($ctx))->toBe($loginResult['user']);

    // 2. 并发竞态（UPDATE 前版本变化）：登录拒绝签发并返回 401
    $conn->beforeUpdateHook = static function () use ($conn, $userId): void {
        $conn->rows[$userId]['session_version'] = 2;
        $conn->beforeUpdateHook = null;
    };
    expect(static fn() => $authService->login('superadmin', 'OldPassword#1', '198.51.100.8', 'PestClient'))
        ->toThrow(AuthException::class);

    $conn->rows[$userId]['session_version'] = 1;
    $loginDev2 = $authService->login('superadmin', 'OldPassword#1', '198.51.100.9', 'PestClient2');

    // 3. 即使事件监听器抛异常，登出 200 与登录失败 401 均不被改写为 500
    CollectingAuthEventListener::$shouldThrow = true;
    $authService->logout($ctx, '198.51.100.8', 'PestClient');

    expect(static fn() => $authenticator->authenticate($authReq))->toThrow(AuthException::class);
    $reqDev2 = new Request("GET /api/v1/auth/me HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$loginDev2['access_token']}\r\n\r\n");
    $ctxDev2 = $authenticator->authenticate($reqDev2);
    expect($ctxDev2->userId())->toBe($userId);

    expect(static fn() => $authService->login('superadmin', 'WrongPass!', '203.0.113.77', 'UA'))
        ->toThrow(AuthException::class);

    // 4. 修改个人密码：旧密码错返 422
    expect(static fn() => $authService->changePassword($ctxDev2, 'WrongOldPass', 'NewPassword#2'))
        ->toThrow(ValidationException::class);

    // 5. C1 回归：改密 DB 提交后同步清理 Redis 故障返回 HTTP 503，旧 ctx(version=1) 与旧 token 仍留在 Redis；
    // Redis 恢复后绝不手动调用 invalidateUserContext()，旧令牌必须立即被数据库权威版本拒绝返 401
    $redis->failingOperations = ['zrange', 'del'];
    expect(static fn() => $authService->changePassword($ctxDev2, 'OldPassword#1', 'NewPassword#2'))
        ->toThrow(ServiceUnavailableException::class);

    $redis->failingOperations = [];
    expect($conn->rows[$userId]['session_version'])->toBe(2)
        ->and($store->getUserContext($userId)['session_version'] ?? null)->toBe(1)
        ->and(static fn() => $authenticator->authenticate($reqDev2))->toThrow(AuthException::class);
});

test('C1 regression: disable, resetPassword, kick, and delete all reject old tokens after Redis 503 recovery with stale ctx retained', function (): void {
    $superActor = new AuthContext(1, [], ['all' => true], true);

    foreach (['disable', 'resetPassword', 'kick', 'delete'] as $operation) {
        Context::destroy();
        $conn = new InMemoryUserConnection();
        $conn->seedUser([
            'id' => 1,
            'username' => 'root',
            'password_hash' => password_hash('RootPass#1', PASSWORD_DEFAULT),
            'nickname' => 'Root',
            'status' => 1,
            'is_super_admin' => 1,
            'session_version' => 1,
        ]);
        $targetUsername = strtolower('target_' . $operation);
        $targetId = $conn->seedUser([
            'id' => 2,
            'username' => $targetUsername,
            'password_hash' => password_hash('TargetPass#1', PASSWORD_DEFAULT),
            'nickname' => 'Target',
            'status' => 1,
            'is_super_admin' => 0,
            'session_version' => 1,
        ]);
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        $redis = new InMemoryRedisConnection(1700000000);
        $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
        $bus = new EventBus(8);
        $bus->boot([]);

        $authService = new AuthService($store, new LoginRateLimiter($redis), $bus);
        $userService = new UserService($store);
        $authenticator = new RedisTokenAuthenticator($store);

        $login = $authService->login($targetUsername, 'TargetPass#1', '1.1.1.1', 'UA');
        $req = new Request("GET /api/v1/auth/me HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$login['access_token']}\r\n\r\n");
        expect($authenticator->authenticate($req)->userId())->toBe($targetId);

        // 注入 Redis 吊销故障，使旧 token 与旧 ctx(version=1, status=1) 完整保留
        $redis->failingOperations = ['zrange', 'del'];
        expect(static function () use ($operation, $userService, $superActor, $targetId): void {
            if ($operation === 'disable') {
                $userService->update($superActor, $targetId, [
                    'nickname' => 'Target',
                    'status' => 0,
                    'has_email' => false,
                    'email' => null,
                    'has_phone' => false,
                    'phone' => null,
                    'has_remark' => false,
                    'remark' => '',
                ]);
            } elseif ($operation === 'resetPassword') {
                $userService->resetPassword($superActor, $targetId, 'ResetPass#999');
            } elseif ($operation === 'kick') {
                $userService->kick($superActor, $targetId);
            } else {
                $userService->delete($superActor, $targetId);
            }
        })->toThrow(ServiceUnavailableException::class);

        // 恢复 Redis 连通性且绝不手动清缓存：旧令牌必须立即被拒返回 401
        $redis->failingOperations = [];
        expect($store->getUserContext($targetId)['session_version'] ?? null)->toBe(1)
            ->and(static fn() => $authenticator->authenticate($req))->toThrow(AuthException::class);
    }
});

test('C2 regression: concurrent kick during token issuance rejects issuance with 401, does not restore stale ctx, and does not emit AdminLoginSucceededEvent', function (): void {
    $conn = new InMemoryUserConnection();
    $userId = $conn->seedUser([
        'username' => 'race_login',
        'password_hash' => password_hash('OldPassword#1', PASSWORD_DEFAULT),
        'nickname' => 'Race',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);

    // 在 DB 登录更新提交后、签发写入令牌（setex）边界确定性交错执行一次完整 kick
    $redis->beforeCommandHook = static function (string $cmd, array $params) use ($redis, $store, $userId): void {
        if ($cmd !== 'setex' || !str_contains((string) ($params[0] ?? ''), 'auth:token:')) {
            return;
        }
        $redis->beforeCommandHook = null;
        (new UserService($store))->kick(new AuthContext(999, [], ['all' => true], true), $userId);
    };

    $bus = new EventBus(8, static fn(string $class): object => new $class());
    $bus->boot([
        AdminLoginSucceededEvent::class => [[CollectingAuthEventListener::class, 'onEvent']],
        AdminLoginFailedEvent::class => [[CollectingAuthEventListener::class, 'onEvent']],
    ]);

    $authService = new AuthService($store, new LoginRateLimiter($redis), $bus);
    expect(static fn() => $authService->login('race_login', 'OldPassword#1', '1.1.1.9', 'UA'))
        ->toThrow(AuthException::class);

    // 确认无残留旧令牌、无旧版本 ctx，且仅派发 AdminLoginFailedEvent（绝不派发冗余 AdminLoginSucceededEvent）
    expect($conn->rows[$userId]['session_version'])->toBe(2)
        ->and($store->getUserContext($userId))->toBeNull()
        ->and($redis->command('zrange', ['bird:' . RedisSessionStore::userTokensKey($userId), 0, -1]))->toBe([])
        ->and(CollectingAuthEventListener::$captured)->toHaveCount(1)
        ->and(CollectingAuthEventListener::$captured[0])->toBeInstanceOf(AdminLoginFailedEvent::class);
});

test('C3 regression: stale changePassword request cannot overwrite concurrent admin password reset', function (): void {
    $conn = new InMemoryUserConnection();
    $userId = $conn->seedUser([
        'username' => 'race_pwd',
        'password_hash' => password_hash('OldPassword#1', PASSWORD_DEFAULT),
        'nickname' => 'RacePwd',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $bus = new EventBus(8);
    $bus->boot([]);
    $authService = new AuthService($store, new LoginRateLimiter($redis), $bus);

    $conn->beforeUpdateHook = static function () use ($conn, $userId): void {
        $conn->rows[$userId]['password_hash'] = password_hash('AdminResetPassword#3', PASSWORD_DEFAULT);
        $conn->rows[$userId]['session_version'] = 2;
        $conn->beforeUpdateHook = null;
    };

    $ctx = new AuthContext($userId, [], ['all' => true], true);
    expect(static fn() => $authService->changePassword($ctx, 'OldPassword#1', 'StaleRequestPassword#4'))
        ->toThrow(AuthException::class);

    expect(password_verify('StaleRequestPassword#4', (string) $conn->rows[$userId]['password_hash']))->toBeFalse();
});
