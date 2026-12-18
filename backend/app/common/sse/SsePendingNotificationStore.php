<?php

declare(strict_types=1);

namespace app\common\sse;

use app\common\http\RequestId;
use support\Log;
use support\Redis;
use Throwable;
use Webman\Config;

/**
 * 按 tokenHash 隔离的一次性短 TTL 待发 SSE 通知存储（用于登录成功欢迎通知等建连前产生的消息）：
 * - 写入时以部署隔离频道为前缀拼接 Redis Key 并设置有限 TTL（默认 30 秒）；
 * - 首次建立 SSE 连接时原子消费（GETDEL）即焚，刷新页面或断线重连绝不重复弹出；
 * - 底层 Redis 异常完全隔离并记录含 X-Request-Id 的结构化日志，绝不阻断登录或 SSE 建连。
 *
 * @phpstan-import-type SseNotificationPayload from SsePayloadValidator
 */
final class SsePendingNotificationStore
{
    public const int DEFAULT_TTL_SECONDS = 30;

    /** @var callable(string, string, int): void */
    private $writer;

    /** @var callable(string): ?string */
    private $consumer;

    private ?string $channelOverride;

    /** @var callable(string, array<string, mixed>): void */
    private $errorLogger;

    /**
     * @param (callable(string, string, int): void)|null $writer
     * @param (callable(string): ?string)|null $consumer
     * @param (callable(string, array<string, mixed>): void)|null $errorLogger
     */
    public function __construct(
        ?callable $writer = null,
        ?callable $consumer = null,
        ?string $channelOverride = null,
        ?callable $errorLogger = null,
    ) {
        $this->writer = $writer ?? static function (string $key, string $value, int $ttlSeconds): void {
            Redis::setEx($key, $ttlSeconds, $value);
        };
        $this->consumer = $consumer ?? static function (string $key): ?string {
            $raw = Redis::eval(
                "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]); end; return v",
                1,
                $key,
            );

            return is_string($raw) && $raw !== '' ? $raw : null;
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
                // 避免日志异常干扰主流程
            }
        };
    }

    /**
     * 为指定令牌哈希登记一条一次性待发 SSE 通知（先校验载荷，Redis 异常静默隔离）。
     *
     * @param array<string, mixed> $notification
     * @return SseNotificationPayload
     */
    public function queueForToken(
        string $tokenHash,
        array $notification,
        int $ttlSeconds = self::DEFAULT_TTL_SECONDS,
    ): array {
        $payload = SsePayloadValidator::normalizeNotification($notification);
        $normalizedHash = trim($tokenHash);
        if ($normalizedHash === '') {
            return $payload;
        }

        $encoded = json_encode([$payload], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (!is_string($encoded)) {
            return $payload;
        }

        $key = $this->buildKey($normalizedHash);
        $ttl = max(5, min(300, $ttlSeconds));

        try {
            ($this->writer)($key, $encoded, $ttl);
        } catch (Throwable $e) {
            ($this->errorLogger)('SSE pending notification queue failed', [
                'request_id' => RequestId::current(),
                'exception' => $e::class,
                'message' => $e->getMessage(),
            ]);
        }

        return $payload;
    }

    /**
     * 原子消费指定令牌哈希对应的一次性待发通知列表（消费即焚，异常隔离返回空列表）。
     *
     * @return list<SseNotificationPayload>
     */
    public function consumeForToken(string $tokenHash): array
    {
        $normalizedHash = trim($tokenHash);
        if ($normalizedHash === '') {
            return [];
        }

        $key = $this->buildKey($normalizedHash);

        try {
            $raw = ($this->consumer)($key);
        } catch (Throwable $e) {
            ($this->errorLogger)('SSE pending notification consume failed', [
                'request_id' => RequestId::current(),
                'exception' => $e::class,
                'message' => $e->getMessage(),
            ]);

            return [];
        }

        if ($raw === null || trim($raw) === '') {
            return [];
        }

        try {
            $decoded = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        } catch (Throwable) {
            return [];
        }

        if (!is_array($decoded)) {
            return [];
        }

        $items = [];
        foreach ($decoded as $entry) {
            if (!is_array($entry)) {
                continue;
            }
            try {
                $items[] = SsePayloadValidator::normalizeNotification($entry);
            } catch (Throwable) {
                // 丢弃畸形条目，不影响后续合法消息
            }
        }

        return $items;
    }

    public function buildKey(string $tokenHash): string
    {
        $channel = $this->channelOverride ?? SseConfig::activeChannel();

        return $channel . ':pending:' . trim($tokenHash);
    }
}
