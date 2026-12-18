<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\database\TransactionManager;
use app\common\http\RequestId;
use app\common\sse\SseConnectionHub;
use app\common\sse\SseConnectionInterface;
use app\common\sse\SseController;
use app\common\sse\SseNotifier;
use app\common\sse\SsePendingNotificationStore;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Grammars\MySqlGrammar;
use Illuminate\Database\Query\Processors\MySqlProcessor;
use Webman\Context;
use Webman\Http\Request;

final class SseFakeTxPdo extends PDO
{
    public bool $active = false;

    public function __construct() {}

    public function beginTransaction(): bool
    {
        $this->active = true;

        return true;
    }

    public function commit(): bool
    {
        $this->active = false;

        return true;
    }

    public function rollBack(): bool
    {
        $this->active = false;

        return true;
    }

    public function inTransaction(): bool
    {
        return $this->active;
    }

    public function exec(string $statement): int|false
    {
        return 0;
    }
}

function makeSseTxConnection(): Connection
{
    $conn = new Connection(new SseFakeTxPdo(), 'bird_test', '', ['driver' => 'mysql', 'name' => 'mysql']);
    $conn->setQueryGrammar(new MySqlGrammar($conn));
    $conn->setPostProcessor(new MySqlProcessor());

    return $conn;
}

afterEach(function (): void {
    Context::destroy();
});

test('SseNotifier publishes notifications and session_revoked envelopes to isolated channel and honors afterCommit/rollback', function (): void {
    $published = [];
    $notifier = new SseNotifier(
        publisher: static function (string $channel, string $message) use (&$published): void {
            /** @var array<string, mixed> $decoded */
            $decoded = json_decode($message, true, 512, JSON_THROW_ON_ERROR);
            $published[] = ['channel' => $channel, 'envelope' => $decoded];
        },
        channelOverride: 'bird:testing:db15:abcd1234:sse:dispatch',
    );

    $conn = makeSseTxConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . BaseTable::CONNECTION, $conn);

    // 1. 事务提交前不发布，最外层提交后才发布
    TransactionManager::run(function () use ($notifier, &$published): void {
        $notifier->pushToUserAfterCommit(7, [
            'level' => 'success',
            'title' => '导出完成',
            'content' => '订单报表已生成',
        ]);
        expect($published)->toBe([]);
    });
    expect($published)->toHaveCount(1);
    expect($published[0]['channel'])->toBe('bird:testing:db15:abcd1234:sse:dispatch');
    expect($published[0]['envelope']['kind'])->toBe('notification');
    expect($published[0]['envelope']['target'])->toBe('user');
    expect($published[0]['envelope']['user_ids'])->toBe(['7']);

    // 2. 事务回滚时丢弃已登记推送
    $published = [];
    try {
        TransactionManager::run(function () use ($notifier): void {
            $notifier->broadcastAfterCommit([
                'level' => 'warning',
                'title' => '不应发出',
                'content' => '事务会回滚',
            ]);
            throw new RuntimeException('force rollback');
        });
    } catch (RuntimeException) {
        // expected
    }
    expect($published)->toBe([]);

    // 3. 用户级与令牌级吊销控制帧字段完整
    $notifier->revokeUserSessions(7, 'kicked', 3, ['hash-old-1'], false);
    $notifier->revokeTokenSessions(['hash-dev-2'], 'logout');
    expect($published)->toHaveCount(2);
    expect($published[0]['envelope']['min_valid_session_version'])->toBe(3);
    expect($published[0]['envelope']['revoked_token_hashes'])->toBe(['hash-old-1']);
    expect($published[0]['envelope']['account_terminated'])->toBeFalse();
    expect($published[1]['envelope']['target'])->toBe('tokens');
    expect($published[1]['envelope']['token_hashes'])->toBe(['hash-dev-2']);
});

test('SseNotifier isolates Redis publish errors with X-Request-Id structured log and does not crash caller', function (): void {
    Context::set(RequestId::CONTEXT_KEY, 'req-sse-err-99');
    $logs = [];

    $notifier = new SseNotifier(
        publisher: static function (): void {
            throw new RuntimeException('Redis connection refused');
        },
        channelOverride: 'bird:local:db0:00000000:sse:dispatch',
        errorLogger: static function (string $msg, array $ctx) use (&$logs): void {
            $logs[] = ['msg' => $msg, 'ctx' => $ctx];
        },
    );

    $notifier->revokeUserSessions(9, 'kicked', 2, ['h1']);
    $notifier->pushToUser(9, ['level' => 'info', 'title' => 'Hi', 'content' => 'Body']);

    expect($logs)->toHaveCount(2);
    expect($logs[0]['ctx']['request_id'])->toBe('req-sse-err-99');
    expect($logs[0]['ctx']['operation'])->toBe('revokeUserSessions');
    expect($logs[1]['ctx']['request_id'])->toBe('req-sse-err-99');
    expect($logs[1]['ctx']['operation'])->toBe('pushToUser');

    // CLI 等需要显式感知传输失败的场景可通过 throwOnTransportError=true 抛出
    expect(static fn(): array => $notifier->pushToUser(
        9,
        ['level' => 'info', 'title' => 'Hi', 'content' => 'Body'],
        true,
    ))->toThrow(RuntimeException::class);
});

test('SsePendingNotificationStore delivers one-time login welcome on first SSE connect only and isolates Redis failures', function (): void {
    $kv = [];
    $store = new SsePendingNotificationStore(
        writer: static function (string $key, string $val, int $ttl) use (&$kv): void {
            $kv[$key] = ['val' => $val, 'ttl' => $ttl];
        },
        consumer: static function (string $key) use (&$kv): ?string {
            if (!isset($kv[$key])) {
                return null;
            }
            $val = $kv[$key]['val'];
            unset($kv[$key]);

            return $val;
        },
        channelOverride: 'bird:testing:db15:abcd1234:sse:dispatch',
    );

    $notifier = new SseNotifier(
        publisher: static function (): void {},
        channelOverride: 'bird:testing:db15:abcd1234:sse:dispatch',
        pendingStore: $store,
    );

    $notifier->queuePendingForToken('tok-hash-login-1', [
        'level' => 'success',
        'title' => '登录成功',
        'content' => '欢迎回来，总管理员',
        'category' => '登录提醒',
        'duration_ms' => 4000,
    ]);

    $hub = new SseConnectionHub();
    $sentFirst = [];
    $conn1 = new class ($sentFirst) implements SseConnectionInterface {
        /** @var list<string> */
        public array $frames;

        /** @param list<string> $frames */
        public function __construct(array &$frames)
        {
            $this->frames = &$frames;
        }

        public function id(): string
        {
            return 'c-first';
        }
        public function send(string $payload): bool
        {
            $this->frames[] = $payload;
            return true;
        }
        public function close(?string $finalPayload = null): void {}
        public function destroy(): void {}
        public function setMaxSendBufferSize(int $bytes): void {}
        public function onBufferFull(callable $callback): void {}
        public function onClose(callable $callback): void {}
    };

    $controller = new SseController(
        hub: $hub,
        afterHeadersFlush: static function (callable $cb): void {
            $cb();
        },
        connectionResolver: static fn(): SseConnectionInterface => $conn1,
        pendingStore: $store,
    );

    Context::set(AuthContext::CONTEXT_KEY, new AuthContext(1, [], ['all' => true, 'dept_ids' => [], 'self_only' => false], true, 'tok-hash-login-1', 1));
    $controller->notifications(new Request("GET /api/v1/sse/notifications HTTP/1.1\r\nHost: localhost\r\n\r\n"));

    expect($sentFirst)->toHaveCount(2);
    expect($sentFirst[0])->toContain("event: connected\n");
    expect($sentFirst[1])->toContain("event: notification\n");
    expect($sentFirst[1])->toContain('欢迎回来，总管理员');

    // 模拟刷新页面或断线重连：同 tokenHash 再次建连时不再重复下发登录欢迎通知
    $sentSecond = [];
    $conn2 = new class ($sentSecond) implements SseConnectionInterface {
        /** @var list<string> */
        public array $frames;

        /** @param list<string> $frames */
        public function __construct(array &$frames)
        {
            $this->frames = &$frames;
        }

        public function id(): string
        {
            return 'c-second';
        }
        public function send(string $payload): bool
        {
            $this->frames[] = $payload;
            return true;
        }
        public function close(?string $finalPayload = null): void {}
        public function destroy(): void {}
        public function setMaxSendBufferSize(int $bytes): void {}
        public function onBufferFull(callable $callback): void {}
        public function onClose(callable $callback): void {}
    };
    $controller2 = new SseController(
        hub: $hub,
        afterHeadersFlush: static function (callable $cb): void {
            $cb();
        },
        connectionResolver: static fn(): SseConnectionInterface => $conn2,
        pendingStore: $store,
    );
    $controller2->notifications(new Request("GET /api/v1/sse/notifications HTTP/1.1\r\nHost: localhost\r\n\r\n"));
    expect($sentSecond)->toHaveCount(1);
    expect($sentSecond[0])->toContain("event: connected\n");

    // 存储异常完全隔离，绝不阻断登录或建连
    Context::set(RequestId::CONTEXT_KEY, 'req-pending-err-1');
    $logs = [];
    $brokenStore = new SsePendingNotificationStore(
        writer: static function (): void {
            throw new RuntimeException('Redis down');
        },
        consumer: static function (): ?string {
            throw new RuntimeException('Redis down');
        },
        channelOverride: 'bird:testing:db15:abcd1234:sse:dispatch',
        errorLogger: static function (string $msg, array $ctx) use (&$logs): void {
            $logs[] = $ctx;
        },
    );
    $brokenStore->queueForToken('tok-err', ['level' => 'success', 'title' => '登录成功', 'content' => '欢迎回来']);
    expect($brokenStore->consumeForToken('tok-err'))->toBe([]);
    expect($logs)->toHaveCount(2);
    expect($logs[0]['request_id'])->toBe('req-pending-err-1');
});
