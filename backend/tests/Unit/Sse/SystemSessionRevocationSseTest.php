<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\exception\ServiceUnavailableException;
use app\common\http\RequestId;
use app\common\sse\SseConnectionHub;
use app\common\sse\SseConnectionInterface;
use app\common\sse\SseNotifier;
use app\common\sse\SsePendingNotificationStore;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\RedisSessionRevalidator;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\UserService;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;

final class SystemSseTestConn implements SseConnectionInterface
{
    private string $id;

    public bool $destroyed = false;

    /** @var list<string> */
    public array $frames = [];

    /** @var list<callable(): void> */
    private array $onClose = [];

    public function __construct(string $id)
    {
        $this->id = $id;
    }

    public function id(): string
    {
        return $this->id;
    }

    public function send(string $payload): bool
    {
        if ($this->destroyed) {
            return false;
        }
        $this->frames[] = $payload;

        return true;
    }

    public function close(?string $finalPayload = null): void
    {
        if ($finalPayload !== null) {
            $this->frames[] = $finalPayload;
        }
        $this->destroy();
    }

    public function destroy(): void
    {
        if ($this->destroyed) {
            return;
        }
        $this->destroyed = true;
        foreach ($this->onClose as $cb) {
            $cb();
        }
    }

    public function setMaxSendBufferSize(int $bytes): void {}

    public function onBufferFull(callable $callback): void {}

    public function onClose(callable $callback): void
    {
        $this->onClose[] = $callback;
    }
}

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('RedisSessionRevalidator checks active, expired, disabled, version-mismatched, and storage-failed sessions without extending token TTL', function (): void {
    $db = new InMemoryUserConnection();
    $userId = $db->seedUser([
        'username' => 'alice',
        'password_hash' => password_hash('Secret#123', PASSWORD_DEFAULT),
        'nickname' => 'Alice',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . BaseTable::CONNECTION, $db);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $revalidator = new RedisSessionRevalidator($store);

    $issued = $store->issueToken($userId, 1, '127.0.0.1', 'Browser');
    // 推进至剩余不足 12 小时（若错误调用 refreshTokenIfNeeded 会把 TTL 续回 86400）
    $redis->advanceSeconds(50000);
    $ttlBefore = $redis->command('ttl', ['bird:' . RedisSessionStore::tokenKey($issued['token_hash'])]);
    expect($ttlBefore)->toBe(36400);

    expect($revalidator->isSessionActive($userId, $issued['token_hash'], 1))->toBeTrue();
    // 严格只读：绝不延长令牌剩余 TTL
    $ttlAfter = $redis->command('ttl', ['bird:' . RedisSessionStore::tokenKey($issued['token_hash'])]);
    expect($ttlAfter)->toBe(36400);

    // 期望 session_version 不匹配 -> 无效
    expect($revalidator->isSessionActive($userId, $issued['token_hash'], 2))->toBeFalse();

    // 数据库中 session_version 递增后（模拟强踢/改密但漏收 Pub/Sub）-> 无效
    $db->rows[$userId]['session_version'] = 2;
    $store->invalidateUserContext($userId);
    expect($revalidator->isSessionActive($userId, $issued['token_hash'], 1))->toBeFalse();

    // 账号被禁用 -> 无效
    $db->rows[$userId]['session_version'] = 1;
    $db->rows[$userId]['status'] = 0;
    $store->invalidateUserContext($userId);
    expect($revalidator->isSessionActive($userId, $issued['token_hash'], 1))->toBeFalse();

    // 恢复启用但令牌自然过期 -> 无效
    $db->rows[$userId]['status'] = 1;
    $store->invalidateUserContext($userId);
    $redis->advanceSeconds(40000);
    expect($revalidator->isSessionActive($userId, $issued['token_hash'], 1))->toBeFalse();

    // Redis 存储故障 -> 抛出 ServiceUnavailableException 供 SSE 基座 fail-closed 关闭
    $redis->failAll = true;
    expect(static fn(): bool => $revalidator->isSessionActive($userId, $issued['token_hash'], 1))
        ->toThrow(ServiceUnavailableException::class);
});

test('delayed kick revocation carries min_valid_session_version and never disconnects newly logged-in session while disconnecting old session', function (): void {
    $db = new InMemoryUserConnection();
    $adminId = $db->seedUser([
        'username' => 'admin',
        'password_hash' => password_hash('Admin#1234', PASSWORD_DEFAULT),
        'nickname' => 'Admin',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    $bobId = $db->seedUser([
        'username' => 'bob',
        'password_hash' => password_hash('BobPass#123', PASSWORD_DEFAULT),
        'nickname' => 'Bob',
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . BaseTable::CONNECTION, $db);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis);

    /** @var list<array<string, mixed>> $queuedEnvelopes */
    $queuedEnvelopes = [];
    $notifier = new SseNotifier(
        publisher: static function (string $channel, string $message) use (&$queuedEnvelopes): void {
            /** @var array<string, mixed> $decoded */
            $decoded = json_decode($message, true, 512, JSON_THROW_ON_ERROR);
            $queuedEnvelopes[] = $decoded;
        },
        channelOverride: 'bird:test:sse',
    );

    $authService = new AuthService($store, $limiter, null, null, null, $notifier);
    $userService = new UserService($store, null, $notifier);
    $authenticator = new RedisTokenAuthenticator($store);
    $hub = new SseConnectionHub();

    // 1. Bob 登录获得 v1 令牌并建立 SSE 连接
    $loginV1 = $authService->login('bob', 'BobPass#123', '127.0.0.1', 'UA-1');
    $reqV1 = new Request("GET /api/v1/sse/notifications HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$loginV1['access_token']}\r\n\r\n");
    $ctxV1 = $authenticator->authenticate($reqV1);
    expect($ctxV1->sessionVersion())->toBe(1);

    $connV1 = new SystemSseTestConn('bob-v1');
    $hub->register($connV1, $ctxV1->userId(), $ctxV1->tokenHash(), $ctxV1->sessionVersion());

    // 2. 超级管理员踢下线 Bob（先缓存住发出的控制消息模拟延迟消费）
    $superActor = new AuthContext($adminId, [], ['all' => true, 'self_only' => false, 'dept_ids' => []], true, 'super-hash', 1);
    $userService->kick($superActor, $bobId);
    expect($queuedEnvelopes)->toHaveCount(1);
    expect($queuedEnvelopes[0]['min_valid_session_version'])->toBe(2);

    // 3. 在延迟控制消息消费之前，Bob 立即重新登录获得 v2 令牌并建立新 SSE 连接
    $loginV2 = $authService->login('bob', 'BobPass#123', '127.0.0.1', 'UA-2');
    $reqV2 = new Request("GET /api/v1/sse/notifications HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$loginV2['access_token']}\r\n\r\n");
    $ctxV2 = $authenticator->authenticate($reqV2);
    expect($ctxV2->sessionVersion())->toBe(2);

    $connV2 = new SystemSseTestConn('bob-v2');
    $hub->register($connV2, $ctxV2->userId(), $ctxV2->tokenHash(), $ctxV2->sessionVersion());

    // 4. 迟到的 kick 控制消息此时抵达 Worker -> 仅断开旧的 v1，绝不误伤新登录的 v2！
    $hub->dispatchEnvelope($queuedEnvelopes[0]);
    expect($connV1->destroyed)->toBeTrue();
    expect($connV1->frames[0])->toContain("event: session_revoked\n");
    expect($connV2->destroyed)->toBeFalse();
    expect($connV2->frames)->toBe([]);
    expect($hub->userConnectionCount($bobId))->toBe(1);
});

test('single-device logout, revokeSession, and revokeOtherSessions precisely disconnect target tokenHash and isolate SSE publish errors', function (): void {
    $db = new InMemoryUserConnection();
    $carolId = $db->seedUser([
        'username' => 'carol',
        'password_hash' => password_hash('Carol#1234', PASSWORD_DEFAULT),
        'nickname' => 'Carol',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . BaseTable::CONNECTION, $db);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis);
    $hub = new SseConnectionHub();

    $notifier = new SseNotifier(
        publisher: static function (string $channel, string $message) use ($hub): void {
            /** @var array<string, mixed> $decoded */
            $decoded = json_decode($message, true, 512, JSON_THROW_ON_ERROR);
            $hub->dispatchEnvelope($decoded);
        },
        channelOverride: 'bird:test:sse',
    );
    $authService = new AuthService($store, $limiter, null, null, null, $notifier);

    $dev1 = $store->issueToken($carolId, 1, '10.0.0.1', 'Dev1');
    $dev2 = $store->issueToken($carolId, 1, '10.0.0.2', 'Dev2');
    $dev3 = $store->issueToken($carolId, 1, '10.0.0.3', 'Dev3');

    $conn1 = new SystemSseTestConn('c1');
    $conn2 = new SystemSseTestConn('c2');
    $conn3 = new SystemSseTestConn('c3');
    $hub->register($conn1, $carolId, $dev1['token_hash'], 1);
    $hub->register($conn2, $carolId, $dev2['token_hash'], 1);
    $hub->register($conn3, $carolId, $dev3['token_hash'], 1);

    $ctx1 = new AuthContext($carolId, [], ['all' => true], true, $dev1['token_hash'], 1);

    // 1. 设备 1 精准下线设备 2 -> 仅断开 conn2，保留 conn1 与 conn3
    $authService->revokeSession($ctx1, RedisSessionStore::deriveSessionId($dev2['token_hash']));
    expect($conn2->destroyed)->toBeTrue();
    expect($conn1->destroyed)->toBeFalse();
    expect($conn3->destroyed)->toBeFalse();

    // 2. 设备 1 一键下线其他设备 -> 仅断开 conn3，保留 conn1
    $res = $authService->revokeOtherSessions($ctx1);
    expect($res['revoked_count'])->toBe(1);
    expect($conn3->destroyed)->toBeTrue();
    expect($conn1->destroyed)->toBeFalse();

    // 3. 设备 1 退出登录时即使 SSE 发布异常也不影响登出成功与令牌吊销
    $logged = [];
    $brokenNotifier = new SseNotifier(
        publisher: static function (): void {
            throw new RuntimeException('PubSub down');
        },
        channelOverride: 'bird:test:sse',
        errorLogger: static function (string $msg, array $ctx) use (&$logged): void {
            $logged[] = $ctx;
        },
    );
    $authServiceBrokenSse = new AuthService($store, $limiter, null, null, null, $brokenNotifier);
    $authServiceBrokenSse->logout($ctx1, '10.0.0.1', 'Dev1');

    expect($store->getTokenPayload($dev1['token_hash']))->toBeNull();
    expect($logged)->toHaveCount(1);
});

test('disable, resetPassword, changePassword, and delete emit expected SSE revocation envelopes and respect version bounds or account termination', function (): void {
    $db = new InMemoryUserConnection();
    $adminId = $db->seedUser([
        'username' => 'rootadmin',
        'password_hash' => password_hash('Root#1234', PASSWORD_DEFAULT),
        'nickname' => 'Root',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    $targetId = $db->seedUser([
        'username' => 'dave',
        'password_hash' => password_hash('DavePass#1', PASSWORD_DEFAULT),
        'nickname' => 'Dave',
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . BaseTable::CONNECTION, $db);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis);

    /** @var list<array<string, mixed>> $envelopes */
    $envelopes = [];
    $notifier = new SseNotifier(
        publisher: static function (string $channel, string $message) use (&$envelopes): void {
            /** @var array<string, mixed> $decoded */
            $decoded = json_decode($message, true, 512, JSON_THROW_ON_ERROR);
            $envelopes[] = $decoded;
        },
        channelOverride: 'bird:test:sse',
    );

    $authService = new AuthService($store, $limiter, null, null, null, $notifier);
    $userService = new UserService($store, null, $notifier);
    $superActor = new AuthContext($adminId, [], ['all' => true, 'self_only' => false, 'dept_ids' => []], true, 'super-hash', 1);
    $hub = new SseConnectionHub();

    // 1. 个人修改密码 -> session_version 1 -> 2，携带 min_valid_session_version = 2
    $tok1 = $store->issueToken($targetId, 1, '127.0.0.1', 'UA-1');
    $authService->changePassword(
        new AuthContext($targetId, [], ['all' => false], false, $tok1['token_hash'], 1),
        'DavePass#1',
        'DavePass#2',
    );
    expect($envelopes)->toHaveCount(1);
    expect($envelopes[0]['payload']['reason'])->toBe('password_changed');
    expect($envelopes[0]['min_valid_session_version'])->toBe(2);
    expect($envelopes[0]['revoked_token_hashes'])->toBe([$tok1['token_hash']]);
    expect($envelopes[0]['account_terminated'])->toBeFalse();

    // 2. 管理员重置密码 -> session_version 2 -> 3，携带 min_valid_session_version = 3
    $tok2 = $store->issueToken($targetId, 2, '127.0.0.1', 'UA-2');
    $userService->resetPassword($superActor, $targetId, 'DavePass#3');
    expect($envelopes)->toHaveCount(2);
    expect($envelopes[1]['payload']['reason'])->toBe('password_reset');
    expect($envelopes[1]['min_valid_session_version'])->toBe(3);
    expect($envelopes[1]['revoked_token_hashes'])->toBe([$tok2['token_hash']]);

    // 3. 禁用账号 -> session_version 3 -> 4，携带 min_valid_session_version = 4
    $tok3 = $store->issueToken($targetId, 3, '127.0.0.1', 'UA-3');
    $userService->update($superActor, $targetId, [
        'nickname' => 'Dave',
        'status' => 0,
        'has_email' => false,
        'email' => null,
        'has_phone' => false,
        'phone' => null,
        'has_remark' => false,
        'remark' => '',
        'has_dept_id' => false,
        'dept_id' => null,
        'has_role_ids' => false,
        'role_ids' => [],
    ]);
    expect($envelopes)->toHaveCount(3);
    expect($envelopes[2]['payload']['reason'])->toBe('account_disabled');
    expect($envelopes[2]['min_valid_session_version'])->toBe(4);
    expect($envelopes[2]['revoked_token_hashes'])->toBe([$tok3['token_hash']]);

    // 4. 删除账号 -> account_terminated = true，立即断开目标用户全部历史活跃连接
    $tok4 = $store->issueToken($targetId, 4, '127.0.0.1', 'UA-4');
    $connBeforeDelete = new SystemSseTestConn('before-delete');
    $hub->register($connBeforeDelete, $targetId, $tok4['token_hash'], 4);

    $userService->delete($superActor, $targetId);
    expect($envelopes)->toHaveCount(4);
    expect($envelopes[3]['payload']['reason'])->toBe('account_deleted');
    expect($envelopes[3]['account_terminated'])->toBeTrue();
    expect($envelopes[3]['revoked_token_hashes'])->toBe([$tok4['token_hash']]);

    $hub->dispatchEnvelope($envelopes[3]);
    expect($connBeforeDelete->destroyed)->toBeTrue();
    expect($connBeforeDelete->frames[0])->toContain("event: session_revoked\n");
    expect($hub->userConnectionCount($targetId))->toBe(0);
});

test('AuthService::login queues one-time SSE welcome notification for issued token and isolates pending store failures', function (): void {
    $db = new InMemoryUserConnection();
    $db->seedUser([
        'username' => 'eve',
        'nickname' => '伊芙管理员',
        'password_hash' => password_hash('EvePass#123', PASSWORD_DEFAULT),
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . BaseTable::CONNECTION, $db);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis);

    // 1. 正常登录：按新签发 tokenHash 登记一次性 success 欢迎通知，消费即焚
    $pendingKv = [];
    $pendingStore = new SsePendingNotificationStore(
        writer: static function (string $key, string $value, int $ttl) use (&$pendingKv): void {
            $pendingKv[$key] = ['value' => $value, 'ttl' => $ttl];
        },
        consumer: static function (string $key) use (&$pendingKv): ?string {
            if (!isset($pendingKv[$key])) {
                return null;
            }
            $value = $pendingKv[$key]['value'];
            unset($pendingKv[$key]);

            return $value;
        },
        channelOverride: 'bird:test:login-welcome',
    );
    $notifier = new SseNotifier(
        publisher: static function (): void {},
        channelOverride: 'bird:test:login-welcome',
        pendingStore: $pendingStore,
    );

    $authService = new AuthService($store, $limiter, null, null, null, $notifier);
    $loginResult = $authService->login('eve', 'EvePass#123', '127.0.0.1', 'UA-Eve-1');
    $tokenHash = hash('sha256', $loginResult['access_token']);

    $consumed = $pendingStore->consumeForToken($tokenHash);
    expect($consumed)->toHaveCount(1);
    expect($consumed[0]['level'])->toBe('success');
    expect($consumed[0]['title'])->toBe('登录成功');
    expect($consumed[0]['content'])->toBe('欢迎回来，伊芙管理员');
    expect($consumed[0]['category'])->toBe('登录提醒');
    expect($consumed[0]['duration_ms'])->toBe(4000);
    // 二次消费为空（刷新/重连不重复弹出）
    expect($pendingStore->consumeForToken($tokenHash))->toBe([]);

    // 2. 待发通知 Redis 写入失败时隔离记录含 request_id 日志，绝不阻断 login() 正常返回有效令牌
    Context::set(RequestId::CONTEXT_KEY, 'req-login-pending-fail');
    $errorLogs = [];
    $brokenPendingStore = new SsePendingNotificationStore(
        writer: static function (): void {
            throw new RuntimeException('Redis pending store unavailable');
        },
        consumer: static fn(): ?string => null,
        channelOverride: 'bird:test:login-welcome',
        errorLogger: static function (string $message, array $ctx) use (&$errorLogs): void {
            $errorLogs[] = ['message' => $message, 'ctx' => $ctx];
        },
    );
    $brokenNotifier = new SseNotifier(
        publisher: static function (): void {},
        channelOverride: 'bird:test:login-welcome',
        pendingStore: $brokenPendingStore,
    );

    $authServiceWithBrokenPending = new AuthService($store, $limiter, null, null, null, $brokenNotifier);
    $secondLogin = $authServiceWithBrokenPending->login('eve', 'EvePass#123', '127.0.0.1', 'UA-Eve-2');
    expect($secondLogin['access_token'])->toBeString()->not->toBe('');
    expect($errorLogs)->toHaveCount(1);
    expect($errorLogs[0]['ctx']['request_id'])->toBe('req-login-pending-fail');
});
