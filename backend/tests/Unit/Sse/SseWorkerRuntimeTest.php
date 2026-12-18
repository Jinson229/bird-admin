<?php

declare(strict_types=1);

use app\common\auth\SessionRevalidatorInterface;
use app\common\sse\SseConnectionHub;
use app\common\sse\SseConnectionInterface;
use app\common\sse\SseNotifier;
use app\common\sse\SseSubscriberInterface;
use app\common\sse\SseWorkerBootstrap;
use app\common\sse\SseWorkerRuntime;

final class InMemorySseSubscriber implements SseSubscriberInterface
{
    public ?string $subscribedChannel = null;

    public bool $closed = false;

    /** @var (callable(string, string): void)|null */
    private $handler = null;

    public function subscribe(string $channel, callable $onMessage): void
    {
        $this->subscribedChannel = $channel;
        $this->handler = $onMessage;
    }

    public function emit(string $channel, string $message): void
    {
        if ($this->handler !== null) {
            ($this->handler)($channel, $message);
        }
    }

    public function close(): void
    {
        $this->closed = true;
    }
}

final class RuntimeTestSseConn implements SseConnectionInterface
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

test('SseWorkerRuntime triggers immediate full session revalidation upon Pub/Sub recovery and isolates different channels', function (): void {
    $hub = new SseConnectionHub();
    $subscriber = new InMemorySseSubscriber();
    $published = [];
    $channelA = 'bird:local:db0:11111111:sse:dispatch';
    $channelB = 'bird:testing:db15:22222222:sse:dispatch';

    $notifier = new SseNotifier(
        publisher: static function (string $channel, string $message) use (&$published): void {
            $published[] = ['channel' => $channel, 'message' => $message];
        },
        channelOverride: $channelA,
    );

    $activeMap = ['hash-live' => true, 'hash-revoked-during-outage' => true];
    $revalidator = new class ($activeMap) implements SessionRevalidatorInterface {
        /** @var array<string, bool> */
        public array $activeMap;

        /**
         * @param array<string, bool> $activeMap
         */
        public function __construct(array &$activeMap)
        {
            $this->activeMap = &$activeMap;
        }

        public function isSessionActive(int|string $userId, string $tokenHash, ?int $expectedSessionVersion = null): bool
        {
            return $this->activeMap[$tokenHash] ?? false;
        }
    };

    $runtime = new SseWorkerRuntime($hub, $subscriber, $notifier, $revalidator, $channelA, 'webman-0');
    $runtime->startSubscription();
    expect($subscriber->subscribedChannel)->toBe($channelA);

    $liveConn = new RuntimeTestSseConn('live');
    $revokedConn = new RuntimeTestSseConn('revoked');
    $hub->register($liveConn, 1, 'hash-live', 1);
    $hub->register($revokedConn, 2, 'hash-revoked-during-outage', 1);

    // 跨环境另一频道消息被严格忽略，不串流也不误踢
    $subscriber->emit($channelB, json_encode([
        'kind' => 'session_revoked',
        'target' => 'user',
        'user_id' => '1',
        'account_terminated' => true,
        'payload' => ['reason' => 'kicked'],
    ], JSON_THROW_ON_ERROR));
    expect($liveConn->destroyed)->toBeFalse();

    // 1. 第 1 次探活发送后未回环（模拟 Pub/Sub 短暂断连）
    $runtime->runProbeTick();
    expect($published)->toHaveCount(1);
    expect($runtime->isSubscriptionDegraded())->toBeFalse();

    // 断连窗口内用户 2 会话已被吊销（漏收了 Pub/Sub 消息）
    $activeMap['hash-revoked-during-outage'] = false;

    // 2. 第 2 次探活发现上一轮探活未收到 -> 标记降级中断
    $runtime->runProbeTick();
    expect($runtime->isSubscriptionDegraded())->toBeTrue();

    // 3. workerman/redis 自动恢复订阅并收到最新 probe 回环 -> 立即触发存量全量复核，清退失效连接且保留有效连接
    $lastProbe = $published[array_key_last($published)];
    $subscriber->emit($lastProbe['channel'], $lastProbe['message']);

    expect($runtime->isSubscriptionDegraded())->toBeFalse();
    expect($revokedConn->destroyed)->toBeTrue();
    expect($revokedConn->frames[0])->toContain("event: session_revoked\n");
    expect($liveConn->destroyed)->toBeFalse();
    expect($hub->activeCount())->toBe(1);
});

test('SseWorkerBootstrap safely skips CLI/test startup when worker is null', function (): void {
    SseWorkerBootstrap::start(null);
    expect(SseWorkerBootstrap::currentRuntime())->toBeNull();
});
