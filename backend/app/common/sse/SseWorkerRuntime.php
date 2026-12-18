<?php

declare(strict_types=1);

namespace app\common\sse;

use app\common\auth\SessionRevalidatorInterface;
use support\Log;
use Throwable;

/**
 * Worker 进程级 SSE 订阅与存量会话复核协调器：
 * - 通过 SseSubscriberInterface 消费跨进程隔离频道消息并转发至 SseConnectionHub；
 * - 周期执行去重只读会话复核；
 * - 通过公开频道轻量 probe 探活帧感知 Pub/Sub 中断与恢复：一旦中断后恢复收到任意消息，立即全量复核存量连接。
 */
final class SseWorkerRuntime
{
    private SseConnectionHub $hub;

    private SseSubscriberInterface $subscriber;

    private SseNotifier $notifier;

    private ?SessionRevalidatorInterface $revalidator;

    private string $channel;

    private string $workerTag;

    /** @var callable(string, array<string, mixed>): void */
    private $errorLogger;

    private bool $started = false;

    private ?string $pendingProbeNonce = null;

    private bool $subscriptionDegraded = false;

    private int $probeSequence = 0;

    /**
     * @param (callable(string, array<string, mixed>): void)|null $errorLogger
     */
    public function __construct(
        SseConnectionHub $hub,
        SseSubscriberInterface $subscriber,
        SseNotifier $notifier,
        ?SessionRevalidatorInterface $revalidator,
        string $channel,
        string $workerTag,
        ?callable $errorLogger = null,
    ) {
        $this->hub = $hub;
        $this->subscriber = $subscriber;
        $this->notifier = $notifier;
        $this->revalidator = $revalidator;
        $this->channel = $channel;
        $this->workerTag = $workerTag;
        $this->errorLogger = $errorLogger ?? static function (string $message, array $context): void {
            Log::error($message, $context);
        };
    }

    /**
     * 启动跨进程频道订阅（幂等）。
     */
    public function startSubscription(): void
    {
        if ($this->started) {
            return;
        }

        $this->subscriber->subscribe($this->channel, function (string $channel, string $message): void {
            $this->handleChannelMessage($channel, $message);
        });
        $this->started = true;
    }

    /**
     * 消费来自隔离频道的 JSON 消息，处理探活恢复检测与业务/控制帧路由。
     */
    public function handleChannelMessage(string $channel, string $rawMessage): void
    {
        if ($channel !== $this->channel) {
            return;
        }

        try {
            $decoded = json_decode($rawMessage, true, 512, JSON_THROW_ON_ERROR);
        } catch (Throwable $e) {
            ($this->errorLogger)('SSE channel received malformed JSON envelope', [
                'channel' => $channel,
                'message' => $e->getMessage(),
            ]);

            return;
        }

        if (!is_array($decoded)) {
            return;
        }

        $kind = $decoded['kind'] ?? null;
        if ($kind === 'probe') {
            if (
                ($decoded['worker_tag'] ?? null) === $this->workerTag
                && ($decoded['nonce'] ?? null) === $this->pendingProbeNonce
            ) {
                $this->pendingProbeNonce = null;
            }
        }

        // 若此前探测到 Pub/Sub 通道曾中断，此时重新收到频道消息即意味着 workerman/redis 已自动恢复订阅，
        // 立即对全部存量活跃连接执行一次全量会话复核，兜底断连窗口内漏收的吊销信号。
        if ($this->subscriptionDegraded) {
            $this->subscriptionDegraded = false;
            $this->runRevalidation();
        }

        if ($kind !== 'probe') {
            $this->hub->dispatchEnvelope($decoded);
        }
    }

    /**
     * 周期探活入口：仅在当前 Worker 存在活跃 SSE 连接时发送轻量 probe 帧，
     * 若上一轮探活未收到回环则标记通道处于降级中断态，等待恢复后立即触发存量复核。
     */
    public function runProbeTick(): void
    {
        if ($this->hub->activeCount() === 0) {
            $this->pendingProbeNonce = null;
            $this->subscriptionDegraded = false;

            return;
        }

        if ($this->pendingProbeNonce !== null) {
            $this->subscriptionDegraded = true;
        }

        $this->probeSequence++;
        $nonce = $this->workerTag . '-' . $this->probeSequence;
        $this->pendingProbeNonce = $nonce;
        $this->notifier->publishProbe($this->workerTag, $nonce);
    }

    /**
     * 周期与恢复后会话有效性复核入口。
     *
     * @return array{checked: int, revoked: int, failed_closed: int}
     */
    public function runRevalidation(): array
    {
        if ($this->revalidator === null) {
            return ['checked' => 0, 'revoked' => 0, 'failed_closed' => 0];
        }

        return $this->hub->revalidateAll($this->revalidator);
    }

    public function isSubscriptionDegraded(): bool
    {
        return $this->subscriptionDegraded;
    }

    public function stop(): void
    {
        $this->started = false;
        $this->pendingProbeNonce = null;
        $this->subscriptionDegraded = false;
        $this->subscriber->close();
    }
}
