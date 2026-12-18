<?php

declare(strict_types=1);

use app\common\auth\SessionRevalidatorInterface;
use app\common\exception\ServiceUnavailableException;
use app\common\sse\SseConnectionHub;
use app\common\sse\SseConnectionInterface;

/**
 * 内存模拟 SSE 连接，支持模拟慢客户端（close() 缓冲未排空不立即关闭）、缓冲满与真实 FD 释放断言。
 */
final class FakeSseConnection implements SseConnectionInterface
{
    private string $id;

    public bool $slowBufferOnClose = false;

    public bool $sendReturnsFalse = false;

    public bool $closed = false;

    public bool $destroyed = false;

    public int $maxSendBufferSize = 0;

    /** @var list<string> */
    public array $sentFrames = [];

    /** @var list<callable(): void> */
    private array $closeListeners = [];

    /** @var list<callable(): void> */
    private array $bufferFullListeners = [];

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
        if ($this->closed || $this->destroyed || $this->sendReturnsFalse) {
            return false;
        }
        $this->sentFrames[] = $payload;

        return true;
    }

    public function close(?string $finalPayload = null): void
    {
        if ($finalPayload !== null) {
            $this->sentFrames[] = $finalPayload;
        }
        if ($this->slowBufferOnClose) {
            // 模拟 Workerman 发送缓冲未排空：暂不触发 destroy/onClose
            return;
        }
        $this->destroy();
    }

    public function destroy(): void
    {
        if ($this->destroyed) {
            return;
        }
        $this->closed = true;
        $this->destroyed = true;
        foreach ($this->closeListeners as $listener) {
            $listener();
        }
    }

    public function setMaxSendBufferSize(int $bytes): void
    {
        $this->maxSendBufferSize = $bytes;
    }

    public function onBufferFull(callable $callback): void
    {
        $this->bufferFullListeners[] = $callback;
    }

    public function onClose(callable $callback): void
    {
        $this->closeListeners[] = $callback;
    }

    public function triggerBufferFull(): void
    {
        foreach ($this->bufferFullListeners as $listener) {
            $listener();
        }
    }
}

test('SseConnectionHub routes user/users/broadcast notifications and enforces per-user cap via immediate destroy()', function (): void {
    $hub = new SseConnectionHub(maxConnectionsPerUser: 2, maxSendBufferSize: 32768);

    $c1 = new FakeSseConnection('c1');
    $c1->slowBufferOnClose = true; // 即使慢客户端未排空，超上限淘汰也必须立即 destroy()
    $c2 = new FakeSseConnection('c2');
    $c3 = new FakeSseConnection('c3');
    $other = new FakeSseConnection('other');

    $hub->register($c1, 10, 'hash-1', 1);
    $hub->register($c2, 10, 'hash-2', 1);
    expect($c1->maxSendBufferSize)->toBe(32768);

    // 第 3 条连接超过单用户上限 2 -> 立即 destroy() 最旧的 c1 释放真实 FD
    $hub->register($c3, 10, 'hash-3', 1);
    expect($c1->destroyed)->toBeTrue();
    expect($hub->userConnectionCount(10))->toBe(2);

    $hub->register($other, 20, 'hash-other', 1);

    // 定向用户推送不串给其他用户
    $delivered = $hub->dispatchEnvelope([
        'kind' => 'notification',
        'target' => 'user',
        'user_ids' => [10],
        'payload' => ['id' => 'n-1', 'level' => 'info', 'title' => 'T', 'content' => 'C'],
    ]);
    expect($delivered)->toBe(2);
    expect($c2->sentFrames)->toHaveCount(1);
    expect($c3->sentFrames)->toHaveCount(1);
    expect($other->sentFrames)->toBe([]);

    // 全员广播触达所有活跃连接
    $broadcastCount = $hub->dispatchEnvelope([
        'kind' => 'notification',
        'target' => 'broadcast',
        'payload' => ['id' => 'n-2', 'level' => 'alert', 'title' => 'Alert', 'content' => 'Boom'],
    ]);
    expect($broadcastCount)->toBe(3);
    expect($other->sentFrames)->toHaveCount(1);
    expect($other->sentFrames[0])->toContain("event: notification\n");
});

test('SseConnectionHub destroys slow connections on buffer full and after graceful close grace timeout', function (): void {
    /** @var array<int, callable(): void> $timers */
    $timers = [];
    $nextTimerId = 1;
    $cancelled = [];

    $hub = new SseConnectionHub(
        maxConnectionsPerUser: 5,
        maxSendBufferSize: 16384,
        closeGraceTimeoutMs: 500,
        scheduleOnce: static function (float $delay, callable $cb) use (&$timers, &$nextTimerId): int {
            $id = $nextTimerId++;
            $timers[$id] = $cb;

            return $id;
        },
        cancelTimer: static function (int|string $id) use (&$timers, &$cancelled): void {
            $cancelled[] = $id;
            unset($timers[(int) $id]);
        },
    );

    // 1. 缓冲满立即 destroy() 释放真实 FD
    $bufferFullConn = new FakeSseConnection('buf-full');
    $hub->register($bufferFullConn, 1, 'hash-bf', 1);
    $bufferFullConn->triggerBufferFull();
    expect($bufferFullConn->destroyed)->toBeTrue();
    expect($hub->activeCount())->toBe(0);

    // 2. 正常客户端优雅关闭：close() 立即销毁并取消宽限定时器
    $fastConn = new FakeSseConnection('fast');
    $hub->register($fastConn, 2, 'hash-fast', 1);
    $hub->dispatchEnvelope([
        'kind' => 'session_revoked',
        'target' => 'tokens',
        'token_hashes' => ['hash-fast'],
        'payload' => ['reason' => 'logout'],
    ]);
    expect($fastConn->destroyed)->toBeTrue();
    expect($fastConn->sentFrames[0])->toContain("event: session_revoked\n");
    expect($hub->closingCount())->toBe(0);
    expect($cancelled)->toHaveCount(1);

    // 3. 慢客户端优雅关闭：sendBuffer 未排空时先保留 closing 态，到达宽限超时后强制 destroy() 释放 FD
    $slowConn = new FakeSseConnection('slow');
    $slowConn->slowBufferOnClose = true;
    $hub->register($slowConn, 3, 'hash-slow', 1);
    $hub->dispatchEnvelope([
        'kind' => 'session_revoked',
        'target' => 'tokens',
        'token_hashes' => ['hash-slow'],
        'payload' => ['reason' => 'kicked'],
    ]);
    expect($hub->activeCount())->toBe(0);
    expect($hub->closingCount())->toBe(1);
    expect($slowConn->destroyed)->toBeFalse();
    expect($timers)->toHaveCount(1);

    // 触发宽限超时回调 -> 立即强制 destroy()
    $timeoutCallback = array_values($timers)[0];
    $timeoutCallback();
    expect($slowConn->destroyed)->toBeTrue();
    expect($hub->closingCount())->toBe(0);
});

test('SseConnectionHub respects min_valid_session_version so delayed revocation never kicks newly logged-in session', function (): void {
    $hub = new SseConnectionHub();

    $oldSession = new FakeSseConnection('old-v1');
    $newSession = new FakeSseConnection('new-v2');
    $hub->register($oldSession, 42, 'hash-v1', 1);
    $hub->register($newSession, 42, 'hash-v2', 2);

    // 迟到的旧全量吊销控制消息（版本由 1 增至 2）到达
    $closed = $hub->dispatchEnvelope([
        'kind' => 'session_revoked',
        'target' => 'user',
        'user_id' => 42,
        'min_valid_session_version' => 2,
        'revoked_token_hashes' => ['hash-v1'],
        'account_terminated' => false,
        'payload' => ['reason' => 'kicked'],
    ]);

    expect($closed)->toBe(1);
    expect($oldSession->destroyed)->toBeTrue();
    expect($oldSession->sentFrames[0])->toContain("event: session_revoked\n");
    expect($newSession->destroyed)->toBeFalse();
    expect($newSession->sentFrames)->toBe([]);
    expect($hub->userConnectionCount(42))->toBe(1);
});

test('SseConnectionHub revalidateAll deduplicates queries, kicks expired sessions, and fails closed without session_revoked on storage error', function (): void {
    $loggedErrors = [];
    $hub = new SseConnectionHub(
        errorLogger: static function (string $msg, array $ctx) use (&$loggedErrors): void {
            $loggedErrors[] = ['msg' => $msg, 'ctx' => $ctx];
        },
    );

    $validA = new FakeSseConnection('valid-a');
    $validB = new FakeSseConnection('valid-b');
    $expired = new FakeSseConnection('expired');
    $storageFail = new FakeSseConnection('storage-fail');

    // validA 和 validB 共享同一 (userId, tokenHash, sessionVersion)，复核只查一次
    $hub->register($validA, 1, 'tok-valid', 1);
    $hub->register($validB, 1, 'tok-valid', 1);
    $hub->register($expired, 2, 'tok-expired', 1);
    $hub->register($storageFail, 3, 'tok-boom', 1);

    $calls = [];
    $revalidator = new class ($calls) implements SessionRevalidatorInterface {
        /** @var list<string> */
        public array $calls;

        /**
         * @param list<string> $calls
         */
        public function __construct(array &$calls)
        {
            $this->calls = &$calls;
        }

        public function isSessionActive(int|string $userId, string $tokenHash, ?int $expectedSessionVersion = null): bool
        {
            $this->calls[] = $userId . ':' . $tokenHash;
            if ($tokenHash === 'tok-valid') {
                return true;
            }
            if ($tokenHash === 'tok-expired') {
                return false;
            }

            throw new ServiceUnavailableException('Redis unavailable');
        }
    };

    $result = $hub->revalidateAll($revalidator);

    expect($result)->toBe(['checked' => 3, 'revoked' => 1, 'failed_closed' => 1]);
    expect($calls)->toBe(['1:tok-valid', '2:tok-expired', '3:tok-boom']);

    // 有效连接保持在线
    expect($validA->destroyed)->toBeFalse();
    expect($validB->destroyed)->toBeFalse();

    // 自然过期连接收到 session_revoked 并关闭
    expect($expired->destroyed)->toBeTrue();
    expect($expired->sentFrames[0])->toContain("event: session_revoked\n");

    // 存储不可用连接直接 fail-closed destroy()，且不下发误导性 session_revoked
    expect($storageFail->destroyed)->toBeTrue();
    expect($storageFail->sentFrames)->toBe([]);
    expect($loggedErrors)->toHaveCount(1);
});

test('SseConnectionHub sendHeartbeats writes comment ping frames and destroys broken connections', function (): void {
    $hub = new SseConnectionHub();

    $healthyA = new FakeSseConnection('hb-a');
    $healthyB = new FakeSseConnection('hb-b');
    $broken = new FakeSseConnection('hb-broken');
    $broken->sendReturnsFalse = true;

    $hub->register($healthyA, 1, 'hash-a', 1);
    $hub->register($healthyB, 2, 'hash-b', 1);
    $hub->register($broken, 3, 'hash-broken', 1);

    $sent = $hub->sendHeartbeats();

    expect($sent)->toBe(2);
    expect($healthyA->sentFrames)->toBe([": ping\n\n"]);
    expect($healthyB->sentFrames)->toBe([": ping\n\n"]);
    expect($healthyA->destroyed)->toBeFalse();
    expect($healthyB->destroyed)->toBeFalse();
    expect($broken->destroyed)->toBeTrue();
    expect($broken->sentFrames)->toBe([]);
    expect($hub->activeCount())->toBe(2);
});

test('SseConnectionHub omits unsafe notification ids containing CR/LF/NUL when framing SSE events', function (): void {
    $hub = new SseConnectionHub();
    $conn = new FakeSseConnection('frame-guard');
    $hub->register($conn, 7, 'hash-7', 1);

    $delivered = $hub->dispatchEnvelope([
        'kind' => 'notification',
        'target' => 'user',
        'user_ids' => [7],
        'payload' => [
            'id' => "task-1\nevent: session_revoked",
            'level' => 'info',
            'title' => 'T',
            'content' => 'C',
        ],
    ]);

    expect($delivered)->toBe(1);
    expect($conn->sentFrames)->toHaveCount(1);
    expect($conn->sentFrames[0])->toContain("event: notification\n");
    expect($conn->sentFrames[0])->not->toContain("event: session_revoked\n");
    expect($conn->sentFrames[0])->not->toContain('id: task-1');
});
