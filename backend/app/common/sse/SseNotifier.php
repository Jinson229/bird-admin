<?php

declare(strict_types=1);

namespace app\common\sse;

use app\common\database\TransactionManager;
use app\common\http\RequestId;
use support\Log;
use support\Redis;
use Throwable;
use Webman\Config;

/**
 * 后端 SSE 统一显式发布门面（供业务模块、核心模块、异步队列消费者与 CLI 命令直接调用）：
 * - 推送载荷在发布/登记前统一经 SsePayloadValidator 严格校验；
 * - 发布侧经同步 support\Redis::publish() 投递至部署级隔离频道，无需在业务侧维护异步连接；
 * - 提供与 TransactionManager 联动的 *AfterCommit 方法，确保不可回滚外部副作用在最外层提交后执行；
 * - 提交后推送与会话吊销控制信号在 Redis 异常时隔离记录含 X-Request-Id 的结构化日志，不破坏业务结果。
 *
 * @phpstan-import-type SseNotificationPayload from SsePayloadValidator
 */
final class SseNotifier
{
    /** @var callable(string, string): void */
    private $publisher;

    private ?string $channelOverride;

    /** @var callable(string, array<string, mixed>): void */
    private $errorLogger;

    private ?SsePendingNotificationStore $pendingStore;

    /**
     * @param (callable(string, string): void)|null $publisher 可选注入发布器（便于单元测试隔离 Redis）
     * @param string|null $channelOverride 可选覆盖发布频道（默认从 SseConfig::activeChannel() 读取）
     * @param (callable(string, array<string, mixed>): void)|null $errorLogger 可选注入错误日志器
     * @param SsePendingNotificationStore|null $pendingStore 可选注入一次性待发通知存储
     */
    public function __construct(
        ?callable $publisher = null,
        ?string $channelOverride = null,
        ?callable $errorLogger = null,
        ?SsePendingNotificationStore $pendingStore = null,
    ) {
        $this->publisher = $publisher ?? static function (string $channel, string $message): void {
            Redis::publish($channel, $message);
        };
        $this->channelOverride = $channelOverride !== null && trim($channelOverride) !== ''
            ? trim($channelOverride)
            : null;
        $this->errorLogger = $errorLogger ?? static function (string $message, array $context): void {
            try {
                if (Config::get('log.default') !== null) {
                    Log::error($message, $context);
                }
            } catch (Throwable) {
                // 日志未初始化或写入失败不得向上抛出影响业务结果
            }
        };
        $this->pendingStore = $pendingStore;
    }

    /**
     * 立即向单个在线用户推送通知。
     *
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function pushToUser(
        int|string $userId,
        array $notification,
        bool $throwOnTransportError = false,
    ): array {
        $payload = SsePayloadValidator::normalizeNotification($notification);
        $this->publishEnvelope([
            'kind' => 'notification',
            'target' => 'user',
            'user_ids' => [(string) $userId],
            'payload' => $payload,
        ], 'pushToUser', $throwOnTransportError);

        return $payload;
    }

    /**
     * 立即向多个在线用户批量推送通知。
     *
     * @param list<int|string> $userIds
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function pushToUsers(
        array $userIds,
        array $notification,
        bool $throwOnTransportError = false,
    ): array {
        $payload = SsePayloadValidator::normalizeNotification($notification);
        $normalizedIds = $this->normalizeUserIds($userIds);
        if ($normalizedIds === []) {
            return $payload;
        }

        $this->publishEnvelope([
            'kind' => 'notification',
            'target' => 'users',
            'user_ids' => $normalizedIds,
            'payload' => $payload,
        ], 'pushToUsers', $throwOnTransportError);

        return $payload;
    }

    /**
     * 立即向当前部署全部在线用户广播通知。
     *
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function broadcast(
        array $notification,
        bool $throwOnTransportError = false,
    ): array {
        $payload = SsePayloadValidator::normalizeNotification($notification);
        $this->publishEnvelope([
            'kind' => 'notification',
            'target' => 'broadcast',
            'payload' => $payload,
        ], 'broadcast', $throwOnTransportError);

        return $payload;
    }

    /**
     * 登记在数据库最外层事务真实提交后向单个在线用户推送通知（事务回滚自动丢弃）。
     *
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function pushToUserAfterCommit(
        int|string $userId,
        array $notification,
        ?string $connectionName = null,
    ): array {
        $payload = SsePayloadValidator::normalizeNotification($notification);
        $envelope = [
            'kind' => 'notification',
            'target' => 'user',
            'user_ids' => [(string) $userId],
            'payload' => $payload,
        ];

        TransactionManager::afterCommit(
            function () use ($envelope): void {
                $this->publishEnvelope($envelope, 'pushToUserAfterCommit', false);
            },
            'sse.pushToUser',
            $connectionName,
        );

        return $payload;
    }

    /**
     * 登记在数据库最外层事务真实提交后向多个在线用户批量推送通知（事务回滚自动丢弃）。
     *
     * @param list<int|string> $userIds
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function pushToUsersAfterCommit(
        array $userIds,
        array $notification,
        ?string $connectionName = null,
    ): array {
        $payload = SsePayloadValidator::normalizeNotification($notification);
        $normalizedIds = $this->normalizeUserIds($userIds);
        if ($normalizedIds === []) {
            return $payload;
        }

        $envelope = [
            'kind' => 'notification',
            'target' => 'users',
            'user_ids' => $normalizedIds,
            'payload' => $payload,
        ];

        TransactionManager::afterCommit(
            function () use ($envelope): void {
                $this->publishEnvelope($envelope, 'pushToUsersAfterCommit', false);
            },
            'sse.pushToUsers',
            $connectionName,
        );

        return $payload;
    }

    /**
     * 登记在数据库最外层事务真实提交后全员广播通知（事务回滚自动丢弃）。
     *
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function broadcastAfterCommit(
        array $notification,
        ?string $connectionName = null,
    ): array {
        $payload = SsePayloadValidator::normalizeNotification($notification);
        $envelope = [
            'kind' => 'notification',
            'target' => 'broadcast',
            'payload' => $payload,
        ];

        TransactionManager::afterCommit(
            function () use ($envelope): void {
                $this->publishEnvelope($envelope, 'broadcastAfterCommit', false);
            },
            'sse.broadcast',
            $connectionName,
        );

        return $payload;
    }

    /**
     * 非阻断下发用户级会话吊销控制信号：
     * 携带有效版本边界 minValidSessionVersion 与本次实际吊销令牌哈希集合，防止迟到控制消息误伤新登录会话；
     * 仅账号彻底删除等不可恢复场景设置 accountTerminated=true。
     *
     * @param list<string> $revokedTokenHashes
     */
    public function revokeUserSessions(
        int|string $userId,
        string $reason = 'session_revoked',
        ?int $minValidSessionVersion = null,
        array $revokedTokenHashes = [],
        bool $accountTerminated = false,
    ): void {
        $normalizedHashes = $this->normalizeTokenHashes($revokedTokenHashes);
        if (!$accountTerminated && $minValidSessionVersion === null && $normalizedHashes === []) {
            return;
        }

        $this->publishEnvelope([
            'kind' => 'session_revoked',
            'target' => 'user',
            'user_id' => (string) $userId,
            'min_valid_session_version' => $minValidSessionVersion,
            'revoked_token_hashes' => $normalizedHashes,
            'account_terminated' => $accountTerminated,
            'payload' => [
                'reason' => trim($reason) !== '' ? trim($reason) : 'session_revoked',
                'revoked_at' => SsePayloadValidator::formatIsoNow(),
            ],
        ], 'revokeUserSessions', false);
    }

    /**
     * 非阻断按精确令牌哈希集合下发会话吊销控制信号（用于单端登出、下线单设备与一键下线其他设备）。
     *
     * @param list<string> $tokenHashes
     */
    public function revokeTokenSessions(
        array $tokenHashes,
        string $reason = 'session_revoked',
    ): void {
        $normalizedHashes = $this->normalizeTokenHashes($tokenHashes);
        if ($normalizedHashes === []) {
            return;
        }

        $this->publishEnvelope([
            'kind' => 'session_revoked',
            'target' => 'tokens',
            'token_hashes' => $normalizedHashes,
            'payload' => [
                'reason' => trim($reason) !== '' ? trim($reason) : 'session_revoked',
                'revoked_at' => SsePayloadValidator::formatIsoNow(),
            ],
        ], 'revokeTokenSessions', false);
    }

    /**
     * 发布轻量 Pub/Sub 通道探活帧（仅用于 Worker 检测订阅中断与恢复，不向客户端发送 SSE 数据）。
     */
    public function publishProbe(string $workerTag, string $nonce): void
    {
        $this->publishEnvelope([
            'kind' => 'probe',
            'worker_tag' => $workerTag,
            'nonce' => $nonce,
        ], 'publishProbe', false);
    }

    /**
     * 为指定令牌哈希登记一条短 TTL 一次性待发通知（例如登录成功欢迎通知），
     * 在该令牌首次建立 SSE 连接时由服务端原子消费下发，Redis 异常静默隔离。
     *
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function queuePendingForToken(
        string $tokenHash,
        array $notification,
        int $ttlSeconds = SsePendingNotificationStore::DEFAULT_TTL_SECONDS,
    ): array {
        $store = $this->pendingStore ?? new SsePendingNotificationStore(
            channelOverride: $this->channelOverride,
            errorLogger: $this->errorLogger,
        );

        return $store->queueForToken($tokenHash, $notification, $ttlSeconds);
    }

    public function channel(): string
    {
        return $this->channelOverride ?? SseConfig::activeChannel();
    }

    /**
     * @param array<string, mixed> $envelope
     */
    private function publishEnvelope(array $envelope, string $operation, bool $throwOnTransportError): void
    {
        $encoded = json_encode($envelope, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (!is_string($encoded)) {
            return;
        }

        $channel = $this->channel();

        try {
            ($this->publisher)($channel, $encoded);
        } catch (Throwable $e) {
            ($this->errorLogger)('SSE Redis publish failed', [
                'request_id' => RequestId::current(),
                'operation' => $operation,
                'channel' => $channel,
                'kind' => $envelope['kind'] ?? 'unknown',
                'exception' => $e::class,
                'message' => $e->getMessage(),
            ]);

            if ($throwOnTransportError) {
                throw $e;
            }
        }
    }

    /**
     * @param list<int|string> $userIds
     * @return list<string>
     */
    private function normalizeUserIds(array $userIds): array
    {
        $seen = [];
        $result = [];
        foreach ($userIds as $userId) {
            $key = trim((string) $userId);
            if ($key === '' || isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $result[] = $key;
        }

        return $result;
    }

    /**
     * @param list<string> $tokenHashes
     * @return list<string>
     */
    private function normalizeTokenHashes(array $tokenHashes): array
    {
        $seen = [];
        $result = [];
        foreach ($tokenHashes as $hash) {
            $trimmed = trim($hash);
            if ($trimmed === '' || isset($seen[$trimmed])) {
                continue;
            }
            $seen[$trimmed] = true;
            $result[] = $trimmed;
        }

        return $result;
    }
}
