<?php

declare(strict_types=1);

namespace app\common\sse;

use app\common\auth\SessionRevalidatorInterface;
use support\Log;
use Throwable;
use Webman\Config;
use Workerman\Protocols\Http\ServerSentEvents;
use Workerman\Timer;
use Workerman\Worker;

/**
 * Worker 进程级 SSE 长连接注册表与分发中枢（仅持有当前 Worker 活跃连接索引，不存请求级业务状态）：
 * - 按 userId / tokenHash / sessionVersion 维护连接元数据；
 * - 强制单连接发送缓冲上限、缓冲满与超单用户上限立即 destroy() 释放真实 FD；
 * - 消费 session_revoked 时严格按版本边界或精确令牌哈希集合过滤，防迟到消息误伤新登录会话；
 * - 优雅关闭附带有限宽限超时强制 destroy() 兜底；
 * - 支持周期及订阅恢复后去重只读会话复核，存储故障时 fail-closed 直接 destroy() 且不下发 session_revoked。
 */
final class SseConnectionHub
{
    private int $maxConnectionsPerUser;

    private int $maxSendBufferSize;

    private int $closeGraceTimeoutMs;

    /** @var callable(float, callable(): void): (int|string|null) */
    private $scheduleOnce;

    /** @var callable(int|string): void */
    private $cancelTimer;

    /** @var callable(string, array<string, mixed>): void */
    private $errorLogger;

    /**
     * @var array<string, array{
     *     connection: SseConnectionInterface,
     *     userId: string,
     *     tokenHash: string|null,
     *     sessionVersion: int|null
     * }>
     */
    private array $connectionsById = [];

    /** @var array<string, list<string>> */
    private array $userConnectionIds = [];

    /** @var array<string, list<string>> */
    private array $tokenHashConnectionIds = [];

    /**
     * 处于优雅关闭等待缓冲排空的连接集合（用于超时强制 destroy() 兜底释放真实 FD）。
     *
     * @var array<string, array{connection: SseConnectionInterface, timerId: int|string|null}>
     */
    private array $closingConnections = [];

    /**
     * @param (callable(float, callable(): void): (int|string|null))|null $scheduleOnce
     * @param (callable(int|string): void)|null $cancelTimer
     * @param (callable(string, array<string, mixed>): void)|null $errorLogger
     */
    public function __construct(
        ?int $maxConnectionsPerUser = null,
        ?int $maxSendBufferSize = null,
        ?int $closeGraceTimeoutMs = null,
        ?callable $scheduleOnce = null,
        ?callable $cancelTimer = null,
        ?callable $errorLogger = null,
    ) {
        $defaults = SseConfig::fromEnv();
        $this->maxConnectionsPerUser = max(1, $maxConnectionsPerUser ?? $defaults['max_connections_per_user']);
        $this->maxSendBufferSize = max(4096, $maxSendBufferSize ?? $defaults['max_send_buffer_size']);
        $this->closeGraceTimeoutMs = max(50, $closeGraceTimeoutMs ?? $defaults['close_grace_timeout_ms']);

        $this->scheduleOnce = $scheduleOnce ?? static function (float $delaySeconds, callable $callback): ?int {
            if (!class_exists(Timer::class) || !class_exists(Worker::class) || Worker::getAllWorkers() === []) {
                return null;
            }

            return Timer::add($delaySeconds, $callback, [], false);
        };

        $this->cancelTimer = $cancelTimer ?? static function (int|string $timerId): void {
            if (is_int($timerId) && class_exists(Timer::class)) {
                Timer::del($timerId);
            }
        };

        $this->errorLogger = $errorLogger ?? static function (string $message, array $context): void {
            try {
                if (Config::get('log.default') !== null) {
                    Log::error($message, $context);
                }
            } catch (Throwable) {
                // 避免日志异常干扰连接清理
            }
        };
    }

    /**
     * 注册已认证的 SSE 连接：配置发送缓冲上限、绑定断开/缓冲满回收并强制执行单用户并发上限。
     */
    public function register(
        SseConnectionInterface $connection,
        int|string $userId,
        ?string $tokenHash = null,
        ?int $sessionVersion = null,
    ): void {
        $connId = $connection->id();
        $userKey = (string) $userId;
        $normalizedHash = $tokenHash !== null && trim($tokenHash) !== '' ? trim($tokenHash) : null;

        // 先移除同一 ID 的旧索引，防止重复注册造成计数漂移
        if (isset($this->connectionsById[$connId])) {
            $this->unregister($connId);
        }

        // 超出单用户每 Worker 并发上限时，立即强制 destroy() 最旧连接释放真实 Socket FD
        $existingForUser = $this->userConnectionIds[$userKey] ?? [];
        while (count($existingForUser) >= $this->maxConnectionsPerUser) {
            $oldestId = array_shift($existingForUser);
            if ($oldestId === null) {
                break;
            }
            $this->forceDestroy($oldestId);
            $existingForUser = $this->userConnectionIds[$userKey] ?? [];
        }

        $connection->setMaxSendBufferSize($this->maxSendBufferSize);
        $connection->onClose(function () use ($connId): void {
            $this->handleConnectionClosed($connId);
        });
        $connection->onBufferFull(function () use ($connId): void {
            $this->forceDestroy($connId);
        });

        $this->connectionsById[$connId] = [
            'connection' => $connection,
            'userId' => $userKey,
            'tokenHash' => $normalizedHash,
            'sessionVersion' => $sessionVersion,
        ];

        $this->userConnectionIds[$userKey][] = $connId;
        if ($normalizedHash !== null) {
            $this->tokenHashConnectionIds[$normalizedHash][] = $connId;
        }
    }

    /**
     * 从活跃索引中移除指定连接（不主动关闭底层 Socket）。
     */
    public function unregister(string $connectionId): void
    {
        $entry = $this->connectionsById[$connectionId] ?? null;
        if ($entry === null) {
            return;
        }

        unset($this->connectionsById[$connectionId]);

        $userKey = $entry['userId'];
        if (isset($this->userConnectionIds[$userKey])) {
            $remaining = [];
            foreach ($this->userConnectionIds[$userKey] as $id) {
                if ($id !== $connectionId) {
                    $remaining[] = $id;
                }
            }
            if ($remaining === []) {
                unset($this->userConnectionIds[$userKey]);
            } else {
                $this->userConnectionIds[$userKey] = $remaining;
            }
        }

        $tokenHash = $entry['tokenHash'];
        if ($tokenHash !== null && isset($this->tokenHashConnectionIds[$tokenHash])) {
            $remaining = [];
            foreach ($this->tokenHashConnectionIds[$tokenHash] as $id) {
                if ($id !== $connectionId) {
                    $remaining[] = $id;
                }
            }
            if ($remaining === []) {
                unset($this->tokenHashConnectionIds[$tokenHash]);
            } else {
                $this->tokenHashConnectionIds[$tokenHash] = $remaining;
            }
        }
    }

    /**
     * 向指定活跃连接发送原始 SSE 帧；发送失败（缓冲满/异常）立即 forceDestroy() 释放 FD。
     */
    public function sendToConnection(string $connectionId, string $frame): bool
    {
        $entry = $this->connectionsById[$connectionId] ?? null;
        if ($entry === null) {
            return false;
        }

        try {
            $ok = $entry['connection']->send($frame);
        } catch (Throwable) {
            $this->forceDestroy($connectionId);

            return false;
        }

        if (!$ok) {
            $this->forceDestroy($connectionId);

            return false;
        }

        return true;
    }

    /**
     * 向本 Worker 内全部活跃连接发送 SSE 心跳注释帧，顺带清理失效连接。
     */
    public function sendHeartbeats(): int
    {
        $sent = 0;
        $connectionIds = array_keys($this->connectionsById);
        foreach ($connectionIds as $connId) {
            if ($this->sendToConnection($connId, ": ping\n\n")) {
                $sent++;
            }
        }

        return $sent;
    }

    /**
     * 消费来自跨进程 Pub/Sub 频道的信封消息，路由投递给本 Worker 匹配的在线连接。
     *
     * @param array<string, mixed> $envelope
     */
    public function dispatchEnvelope(array $envelope): int
    {
        $kind = $envelope['kind'] ?? null;
        if ($kind === 'notification') {
            return $this->dispatchNotificationEnvelope($envelope);
        }
        if ($kind === 'session_revoked') {
            return $this->dispatchSessionRevokedEnvelope($envelope);
        }

        return 0;
    }

    /**
     * 对本 Worker 全部活跃连接执行去重只读会话有效性复核：
     * - 有效：保持在线（绝不触发滑动续期）；
     * - 失效：下发 session_revoked 并启动带宽限超时的优雅关闭；
     * - 存储异常：fail-closed 立即 forceDestroy() 且不下发 session_revoked，交由客户端退避重连重新鉴权。
     *
     * @return array{checked: int, revoked: int, failed_closed: int}
     */
    public function revalidateAll(SessionRevalidatorInterface $revalidator): array
    {
        $snapshot = $this->connectionsById;
        if ($snapshot === []) {
            return ['checked' => 0, 'revoked' => 0, 'failed_closed' => 0];
        }

        // 按 (userId, tokenHash, sessionVersion) 分组去重，防止同一令牌多连接重复查询 Redis/DB
        /** @var array<string, array{userId: string, tokenHash: string|null, sessionVersion: int|null, connIds: list<string>}> $groups */
        $groups = [];
        foreach ($snapshot as $connId => $meta) {
            $groupKey = $meta['userId'] . '|' . ($meta['tokenHash'] ?? '') . '|' . ($meta['sessionVersion'] === null ? 'null' : (string) $meta['sessionVersion']);
            if (!isset($groups[$groupKey])) {
                $groups[$groupKey] = [
                    'userId' => $meta['userId'],
                    'tokenHash' => $meta['tokenHash'],
                    'sessionVersion' => $meta['sessionVersion'],
                    'connIds' => [],
                ];
            }
            $groups[$groupKey]['connIds'][] = $connId;
        }

        $checked = 0;
        $revoked = 0;
        $failedClosed = 0;

        foreach ($groups as $group) {
            $checked++;
            $tokenHash = $group['tokenHash'];
            if ($tokenHash === null) {
                foreach ($group['connIds'] as $connId) {
                    if ($this->gracefulCloseWithSessionRevoked($connId, 'session_expired_or_revoked')) {
                        $revoked++;
                    }
                }
                continue;
            }

            try {
                $userIdArg = ctype_digit($group['userId']) ? (int) $group['userId'] : $group['userId'];
                $isActive = $revalidator->isSessionActive($userIdArg, $tokenHash, $group['sessionVersion']);
            } catch (Throwable $e) {
                ($this->errorLogger)('SSE session revalidation failed; closing affected connections fail-closed', [
                    'user_id' => $group['userId'],
                    'exception' => $e::class,
                    'message' => $e->getMessage(),
                ]);
                foreach ($group['connIds'] as $connId) {
                    if (isset($this->connectionsById[$connId])) {
                        $this->forceDestroy($connId);
                        $failedClosed++;
                    }
                }
                continue;
            }

            if (!$isActive) {
                foreach ($group['connIds'] as $connId) {
                    if ($this->gracefulCloseWithSessionRevoked($connId, 'session_expired_or_revoked')) {
                        $revoked++;
                    }
                }
            }
        }

        return [
            'checked' => $checked,
            'revoked' => $revoked,
            'failed_closed' => $failedClosed,
        ];
    }

    public function activeCount(): int
    {
        return count($this->connectionsById);
    }

    public function closingCount(): int
    {
        return count($this->closingConnections);
    }

    public function userConnectionCount(int|string $userId): int
    {
        return count($this->userConnectionIds[(string) $userId] ?? []);
    }

    /**
     * 清理全部索引与挂起超时定时器（仅供测试或 Worker 停机清理）。
     */
    public function reset(): void
    {
        foreach ($this->closingConnections as $closing) {
            if ($closing['timerId'] !== null) {
                ($this->cancelTimer)($closing['timerId']);
            }
        }
        $this->connectionsById = [];
        $this->userConnectionIds = [];
        $this->tokenHashConnectionIds = [];
        $this->closingConnections = [];
    }

    /**
     * @param array<string, mixed> $envelope
     */
    private function dispatchNotificationEnvelope(array $envelope): int
    {
        $payload = $envelope['payload'] ?? null;
        if (!is_array($payload)) {
            return 0;
        }

        $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (!is_string($json)) {
            return 0;
        }

        $frameData = [
            'event' => 'notification',
            'data' => $json,
        ];
        if (
            isset($payload['id'])
            && is_string($payload['id'])
            && $payload['id'] !== ''
            && preg_match('/[\x00-\x1F\x7F]/', $payload['id']) !== 1
        ) {
            $frameData['id'] = $payload['id'];
        }
        $frame = (string) new ServerSentEvents($frameData);

        $target = $envelope['target'] ?? null;
        $targetConnectionIds = [];

        if ($target === 'broadcast') {
            $targetConnectionIds = array_keys($this->connectionsById);
        } elseif ($target === 'user' || $target === 'users') {
            $rawUserIds = $envelope['user_ids'] ?? [];
            if (is_array($rawUserIds)) {
                $seen = [];
                foreach ($rawUserIds as $rawUserId) {
                    if (!is_int($rawUserId) && !is_string($rawUserId)) {
                        continue;
                    }
                    $userKey = (string) $rawUserId;
                    foreach ($this->userConnectionIds[$userKey] ?? [] as $connId) {
                        if (!isset($seen[$connId])) {
                            $seen[$connId] = true;
                            $targetConnectionIds[] = $connId;
                        }
                    }
                }
            }
        }

        $delivered = 0;
        foreach ($targetConnectionIds as $connId) {
            if ($this->sendToConnection($connId, $frame)) {
                $delivered++;
            }
        }

        return $delivered;
    }

    /**
     * @param array<string, mixed> $envelope
     */
    private function dispatchSessionRevokedEnvelope(array $envelope): int
    {
        $payload = is_array($envelope['payload'] ?? null) ? $envelope['payload'] : [];
        $reason = is_string($payload['reason'] ?? null) && trim($payload['reason']) !== ''
            ? trim($payload['reason'])
            : 'session_revoked';
        $revokedAt = is_string($payload['revoked_at'] ?? null) && trim($payload['revoked_at']) !== ''
            ? trim($payload['revoked_at'])
            : SsePayloadValidator::formatIsoNow();

        $target = $envelope['target'] ?? null;
        $matchedIds = [];

        if ($target === 'tokens') {
            $tokenHashes = $this->extractStringList($envelope['token_hashes'] ?? []);
            $seen = [];
            foreach ($tokenHashes as $hash) {
                foreach ($this->tokenHashConnectionIds[$hash] ?? [] as $connId) {
                    if (!isset($seen[$connId])) {
                        $seen[$connId] = true;
                        $matchedIds[] = $connId;
                    }
                }
            }
        } elseif ($target === 'user') {
            $rawUserId = $envelope['user_id'] ?? null;
            if (!is_int($rawUserId) && !is_string($rawUserId)) {
                return 0;
            }
            $userKey = (string) $rawUserId;
            $accountTerminated = ($envelope['account_terminated'] ?? false) === true;
            $minValidVersion = is_int($envelope['min_valid_session_version'] ?? null)
                ? $envelope['min_valid_session_version']
                : null;
            $revokedTokenHashes = $this->extractStringList($envelope['revoked_token_hashes'] ?? []);
            $revokedHashLookup = array_fill_keys($revokedTokenHashes, true);

            foreach ($this->userConnectionIds[$userKey] ?? [] as $connId) {
                $meta = $this->connectionsById[$connId] ?? null;
                if ($meta === null) {
                    continue;
                }

                $matches = false;
                if ($accountTerminated) {
                    $matches = true;
                } else {
                    if ($meta['tokenHash'] !== null && isset($revokedHashLookup[$meta['tokenHash']])) {
                        $matches = true;
                    } elseif ($minValidVersion !== null && $meta['sessionVersion'] !== null && $meta['sessionVersion'] < $minValidVersion) {
                        $matches = true;
                    }
                }

                if ($matches) {
                    $matchedIds[] = $connId;
                }
            }
        }

        $closed = 0;
        foreach ($matchedIds as $connId) {
            if ($this->gracefulCloseWithSessionRevoked($connId, $reason, $revokedAt)) {
                $closed++;
            }
        }

        return $closed;
    }

    private function gracefulCloseWithSessionRevoked(
        string $connectionId,
        string $reason,
        ?string $revokedAt = null,
    ): bool {
        $entry = $this->connectionsById[$connectionId] ?? null;
        if ($entry === null) {
            return false;
        }

        $connection = $entry['connection'];
        $this->unregister($connectionId);

        $json = json_encode([
            'reason' => $reason,
            'revoked_at' => $revokedAt ?? SsePayloadValidator::formatIsoNow(),
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $frame = (string) new ServerSentEvents([
            'event' => 'session_revoked',
            'data' => is_string($json) ? $json : '{"reason":"session_revoked"}',
        ]);

        // 先登记优雅关闭兜底超时，再调用 close()：若缓冲为空 close() 会同步触发 onClose 自动取消该定时器；
        // 若慢客户端缓冲未排空导致暂处 CLOSING，则到期强制 destroy() 立即释放 FD。
        $delaySeconds = $this->closeGraceTimeoutMs / 1000.0;
        $timerId = ($this->scheduleOnce)($delaySeconds, function () use ($connectionId): void {
            $closing = $this->closingConnections[$connectionId] ?? null;
            if ($closing === null) {
                return;
            }
            unset($this->closingConnections[$connectionId]);
            try {
                $closing['connection']->destroy();
            } catch (Throwable) {
                // 连接已释放时忽略
            }
        });

        $this->closingConnections[$connectionId] = [
            'connection' => $connection,
            'timerId' => $timerId,
        ];

        try {
            $connection->close($frame);
        } catch (Throwable) {
            $this->finalizeClosingDestroy($connectionId);
        }

        return true;
    }

    private function forceDestroy(string $connectionId): void
    {
        $entry = $this->connectionsById[$connectionId] ?? null;
        if ($entry !== null) {
            $this->unregister($connectionId);
            try {
                $entry['connection']->destroy();
            } catch (Throwable) {
                // 忽略已断开连接的销毁异常
            }

            return;
        }

        $this->finalizeClosingDestroy($connectionId);
    }

    private function finalizeClosingDestroy(string $connectionId): void
    {
        $closing = $this->closingConnections[$connectionId] ?? null;
        if ($closing === null) {
            return;
        }

        unset($this->closingConnections[$connectionId]);
        if ($closing['timerId'] !== null) {
            ($this->cancelTimer)($closing['timerId']);
        }

        try {
            $closing['connection']->destroy();
        } catch (Throwable) {
            // 忽略已释放连接异常
        }
    }

    private function handleConnectionClosed(string $connectionId): void
    {
        $this->unregister($connectionId);

        $closing = $this->closingConnections[$connectionId] ?? null;
        if ($closing !== null) {
            unset($this->closingConnections[$connectionId]);
            if ($closing['timerId'] !== null) {
                ($this->cancelTimer)($closing['timerId']);
            }
        }
    }

    /**
     * @return list<string>
     */
    private function extractStringList(mixed $raw): array
    {
        if (!is_array($raw)) {
            return [];
        }

        $items = [];
        foreach ($raw as $item) {
            if (is_string($item) && trim($item) !== '') {
                $items[] = trim($item);
            }
        }

        return array_values(array_unique($items));
    }
}
