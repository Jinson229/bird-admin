<?php

declare(strict_types=1);

namespace app\common\sse;

use app\common\config\Env;

/**
 * SSE 推送基座配置解析器：统一环境变量读取与部署级 Redis Pub/Sub 频道隔离命名，
 * 避免共用同一 Redis 实例的不同环境或不同 REDIS_DATABASE 之间发生消息串流与误踢会话。
 */
final class SseConfig
{
    public const int DEFAULT_HEARTBEAT_INTERVAL = 25;

    public const int DEFAULT_SESSION_REVALIDATE_INTERVAL = 60;

    public const int DEFAULT_PUBSUB_PROBE_INTERVAL = 30;

    public const int DEFAULT_MAX_CONNECTIONS_PER_USER = 10;

    public const int DEFAULT_MAX_SEND_BUFFER_SIZE = 65536;

    public const int DEFAULT_CLOSE_GRACE_TIMEOUT_MS = 1000;

    /**
     * 按当前部署坐标解析 Redis Pub/Sub 频道名：
     * - 显式配置非空 SSE_REDIS_CHANNEL 时直接使用；
     * - 否则纳入 APP_ENV、REDIS_DATABASE 与 DB_DATABASE|APP_KEY 摘要自动生成隔离频道名。
     */
    public static function resolveRedisChannel(
        ?string $explicitChannel,
        string $appEnv,
        int $redisDatabase,
        string $dbDatabase,
        string $appKey,
    ): string {
        if ($explicitChannel !== null && trim($explicitChannel) !== '') {
            return trim($explicitChannel);
        }

        $normalizedEnv = preg_replace('/[^a-zA-Z0-9._-]+/', '-', trim($appEnv));
        if (!is_string($normalizedEnv) || $normalizedEnv === '') {
            $normalizedEnv = 'local';
        }
        $normalizedEnv = strtolower($normalizedEnv);

        $fingerprint = substr(hash('sha256', trim($dbDatabase) . '|' . trim($appKey)), 0, 8);

        return sprintf('bird:%s:db%d:%s:sse:dispatch', $normalizedEnv, $redisDatabase, $fingerprint);
    }

    /**
     * 从当前运行环境变量组装完整 SSE 配置数组。
     *
     * @return array{
     *     redis_channel: string,
     *     heartbeat_interval: int,
     *     session_revalidate_interval: int,
     *     pubsub_probe_interval: int,
     *     max_connections_per_user: int,
     *     max_send_buffer_size: int,
     *     close_grace_timeout_ms: int
     * }
     */
    public static function fromEnv(): array
    {
        $explicitChannel = Env::get('SSE_REDIS_CHANNEL');
        $appEnv = Env::string('APP_ENV', 'local');
        $redisDatabase = Env::int('REDIS_DATABASE', 0);
        $dbDatabase = Env::string('DB_DATABASE', 'bird_admin');
        $appKey = Env::string('APP_KEY', '');

        return [
            'redis_channel' => self::resolveRedisChannel(
                $explicitChannel,
                $appEnv,
                $redisDatabase,
                $dbDatabase,
                $appKey,
            ),
            'heartbeat_interval' => max(5, Env::int('SSE_HEARTBEAT_INTERVAL', self::DEFAULT_HEARTBEAT_INTERVAL)),
            'session_revalidate_interval' => max(
                5,
                Env::int('SSE_SESSION_REVALIDATE_INTERVAL', self::DEFAULT_SESSION_REVALIDATE_INTERVAL),
            ),
            'pubsub_probe_interval' => max(
                5,
                Env::int('SSE_PUBSUB_PROBE_INTERVAL', self::DEFAULT_PUBSUB_PROBE_INTERVAL),
            ),
            'max_connections_per_user' => max(
                1,
                Env::int('SSE_MAX_CONNECTIONS_PER_USER', self::DEFAULT_MAX_CONNECTIONS_PER_USER),
            ),
            'max_send_buffer_size' => max(
                4096,
                Env::int('SSE_MAX_SEND_BUFFER_SIZE', self::DEFAULT_MAX_SEND_BUFFER_SIZE),
            ),
            'close_grace_timeout_ms' => max(
                50,
                Env::int('SSE_CLOSE_GRACE_TIMEOUT_MS', self::DEFAULT_CLOSE_GRACE_TIMEOUT_MS),
            ),
        ];
    }

    /**
     * 读取当前生效的 SSE 频道名（优先读取 config('sse.redis_channel')，测试/CLI 回退环境变量）。
     */
    public static function activeChannel(): string
    {
        $configured = config('sse.redis_channel');
        if (is_string($configured) && trim($configured) !== '') {
            return trim($configured);
        }

        return self::fromEnv()['redis_channel'];
    }
}
