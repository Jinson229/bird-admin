<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\config\Env;
use app\common\exception\ServiceUnavailableException;
use app\common\exception\TooManyRequestsException;
use app\common\http\RequestId;
use app\common\i18n\Translator;
use Illuminate\Redis\Connections\Connection;
use support\Log;
use support\Redis as SupportRedis;
use Throwable;
use Webman\Config;

/**
 * 基于 Webman 原生 support\Redis 与单条 Lua 脚本的登录失败防暴力破解限流器。
 * 将 15 分钟失败计数窗口（login_fail）与第 5 次失败起完整 15 分钟锁定期（login_lock）分离，
 * 避免计数窗口末尾触发第 5 次失败时提前解锁。
 */
final class LoginRateLimiter
{
    public const int DEFAULT_FAIL_WINDOW = 900;

    public const int DEFAULT_LOCK_TTL = 900;

    public const int DEFAULT_MAX_ATTEMPTS = 5;

    /**
     * 原子递增失败计数并在首次写入设置窗口 TTL；达到上限时原子设置独立锁定键并清除计数键。
     */
    private const string RECORD_FAILURE_LUA = <<<'LUA'
local failKey = KEYS[1]
local lockKey = KEYS[2]
local windowTtl = tonumber(ARGV[1])
local lockTtl = tonumber(ARGV[2])
local maxAttempts = tonumber(ARGV[3])
local count = redis.call('INCR', failKey)
if count == 1 then
    redis.call('EXPIRE', failKey, windowTtl)
end
if count >= maxAttempts then
    redis.call('SET', lockKey, '1', 'EX', lockTtl)
    redis.call('DEL', failKey)
end
return count
LUA;

    private ?Connection $redis;

    private string $keyPrefix;

    private int $failWindowSeconds;

    private int $lockTtlSeconds;

    private int $maxAttempts;

    public function __construct(
        ?Connection $redis = null,
        ?int $failWindowSeconds = null,
        ?int $lockTtlSeconds = null,
        ?int $maxAttempts = null,
        string $keyPrefix = 'bird:',
    ) {
        $this->redis = $redis;
        $this->keyPrefix = $keyPrefix;
        $this->failWindowSeconds = max(1, $failWindowSeconds ?? Env::int('AUTH_LOGIN_FAIL_WINDOW', self::DEFAULT_FAIL_WINDOW));
        $this->lockTtlSeconds = max(1, $lockTtlSeconds ?? Env::int('AUTH_LOGIN_LOCK_TTL', self::DEFAULT_LOCK_TTL));
        $this->maxAttempts = max(1, $maxAttempts ?? Env::int('AUTH_LOGIN_MAX_ATTEMPTS', self::DEFAULT_MAX_ATTEMPTS));
    }

    /**
     * 校验当前 username + IP 是否处于独立锁定期，命中即抛出 HTTP 429。
     */
    public function assertNotLocked(string $username, string $clientIp): void
    {
        $lockKey = $this->prefix(self::lockKey($username, $clientIp));

        try {
            $locked = (int) $this->connection()->command('exists', [$lockKey]) > 0;
        } catch (Throwable $e) {
            $this->failClosed('assertNotLocked', $e);
        }

        if ($locked) {
            throw new TooManyRequestsException(Translator::trans('auth.too_many_login_attempts', [], 'system'));
        }
    }

    /**
     * 原子记录一次登录失败；当计数达到上限时自动切换为完整锁定期并返回累计失败次数。
     */
    public function recordFailure(string $username, string $clientIp): int
    {
        $failKey = $this->prefix(self::failKey($username, $clientIp));
        $lockKey = $this->prefix(self::lockKey($username, $clientIp));

        try {
            $result = $this->connection()->command('eval', [
                self::RECORD_FAILURE_LUA,
                [$failKey, $lockKey, $this->failWindowSeconds, $this->lockTtlSeconds, $this->maxAttempts],
                2,
            ]);

            return (int) $result;
        } catch (Throwable $e) {
            $this->failClosed('recordFailure', $e);
        }
    }

    /**
     * 登录成功后清除对应账号与 IP 的失败计数与锁定状态。
     */
    public function clear(string $username, string $clientIp): void
    {
        try {
            $this->connection()->command('del', [[
                $this->prefix(self::failKey($username, $clientIp)),
                $this->prefix(self::lockKey($username, $clientIp)),
            ]]);
        } catch (Throwable $e) {
            $this->failClosed('clear', $e);
        }
    }

    public static function failKey(string $username, string $clientIp): string
    {
        return 'auth:login_fail:' . self::digest($username, $clientIp);
    }

    public static function lockKey(string $username, string $clientIp): string
    {
        return 'auth:login_lock:' . self::digest($username, $clientIp);
    }

    private function connection(): Connection
    {
        return $this->redis ?? SupportRedis::connection('default');
    }

    private function prefix(string $key): string
    {
        return $this->keyPrefix . $key;
    }

    private static function digest(string $username, string $clientIp): string
    {
        return hash('sha256', strtolower(trim($username)) . '|' . trim($clientIp));
    }

    private function failClosed(string $operation, Throwable $exception): never
    {
        try {
            if (Config::get('log.default') !== null) {
                Log::error('Login rate limiter Redis operation failed.', [
                    'operation' => $operation,
                    'request_id' => RequestId::current(),
                    'exception_class' => $exception::class,
                    'message' => $exception->getMessage(),
                ]);
            }
        } catch (Throwable) {
            // 忽略次级日志异常
        }

        throw new ServiceUnavailableException(Translator::trans('auth.auth_service_unavailable', [], 'system'), 50300, $exception);
    }
}
