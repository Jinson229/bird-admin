<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\config\Env;
use app\common\exception\ServiceUnavailableException;
use app\common\http\RequestId;
use Illuminate\Redis\Connections\Connection;
use support\Log;
use support\Redis as SupportRedis;
use Throwable;
use Webman\Config;

/**
 * 基于 Webman 原生 support\Redis 连接与双层键/ZSET 索引的有状态会话存储。
 * - {prefix}auth:token:{sha256}       会话元数据与签发时 session_version（TTL 24h，剩余 <12h 滑动续期）
 * - {prefix}auth:user_tokens:{uid}    ZSET 活跃索引（member=hash, score=expireAt），签发/续期/登出同步维护并清理过期成员
 * - {prefix}auth:ctx:{uid}            账号启用态、超管标识、session_version、权限码与数据范围缓存（TTL 15min）
 * 任意底层 Redis 异常均记录含 X-Request-Id 的日志并抛出 HTTP 503 ServiceUnavailableException（fail-closed）。
 *
 * @phpstan-type TokenPayload array{
 *     user_id: int,
 *     session_version: int,
 *     issued_at: int,
 *     ip: string,
 *     ua: string
 * }
 * @phpstan-type UserContextCache array{
 *     status: int,
 *     is_super_admin: bool,
 *     session_version: int,
 *     rbac_version?: int,
 *     dept_id: int|null,
 *     permissions: list<string>,
 *     data_scope: array<string, mixed>
 * }
 */
final class RedisSessionStore
{
    public const int DEFAULT_TOKEN_TTL = 86400;

    public const int DEFAULT_REFRESH_THRESHOLD = 43200;

    public const int DEFAULT_CTX_TTL = 900;

    private const int INDEX_TTL_BUFFER = 60;

    private ?Connection $redis;

    private string $keyPrefix;

    private int $tokenTtl;

    private int $refreshThreshold;

    private int $ctxTtl;

    /** @var (callable(): int)|null */
    private $clock;

    /**
     * @param (callable(): int)|null $clock
     */
    public function __construct(
        ?Connection $redis = null,
        ?int $tokenTtl = null,
        ?int $refreshThreshold = null,
        ?int $ctxTtl = null,
        ?callable $clock = null,
        string $keyPrefix = 'bird:',
    ) {
        $this->redis = $redis;
        $this->keyPrefix = $keyPrefix;
        $this->tokenTtl = max(60, $tokenTtl ?? Env::int('AUTH_TOKEN_TTL', self::DEFAULT_TOKEN_TTL));
        $this->refreshThreshold = max(30, $refreshThreshold ?? Env::int('AUTH_TOKEN_REFRESH_THRESHOLD', self::DEFAULT_REFRESH_THRESHOLD));
        $this->ctxTtl = max(30, $ctxTtl ?? Env::int('AUTH_CTX_TTL', self::DEFAULT_CTX_TTL));
        $this->clock = $clock;
    }

    public function tokenTtl(): int
    {
        return $this->tokenTtl;
    }

    /**
     * 签发 256-bit 随机 Bearer Token，仅向 Redis 写入 sha256 哈希并同步维护 ZSET 活跃索引。
     *
     * @return array{token: string, token_hash: string, expires_in: int}
     */
    public function issueToken(
        int $userId,
        int $sessionVersion,
        string $clientIp,
        string $userAgent,
    ): array {
        $plainToken = bin2hex(random_bytes(32));
        $tokenHash = hash('sha256', $plainToken);
        $now = $this->now();
        $expireAt = $now + $this->tokenTtl;

        $payload = [
            'user_id' => $userId,
            'session_version' => $sessionVersion,
            'issued_at' => $now,
            'ip' => $clientIp,
            'ua' => mb_substr($userAgent, 0, 255),
        ];

        $tokenKey = $this->prefix(self::tokenKey($tokenHash));
        $indexKey = $this->prefix(self::userTokensKey($userId));

        try {
            $conn = $this->connection();
            $encoded = json_encode($payload, JSON_THROW_ON_ERROR);
            $conn->command('setex', [$tokenKey, $this->tokenTtl, $encoded]);
            // 同步更新 ZSET 过期时间戳、清理已过期成员并刷新索引 TTL，保证索引永不早于活跃令牌过期
            $conn->command('zadd', [$indexKey, (float) $expireAt, $tokenHash]);
            $conn->command('zremrangebyscore', [$indexKey, '-inf', (string) $now]);
            $conn->command('expire', [$indexKey, $this->tokenTtl + self::INDEX_TTL_BUFFER]);
        } catch (Throwable $e) {
            $this->failClosed('issueToken', $e);
        }

        return [
            'token' => $plainToken,
            'token_hash' => $tokenHash,
            'expires_in' => $this->tokenTtl,
        ];
    }

    /**
     * 按令牌哈希读取会话元数据；不存在或损坏返回 null，Redis 不可用抛 HTTP 503。
     *
     * @return TokenPayload|null
     */
    public function getTokenPayload(string $tokenHash): ?array
    {
        try {
            $raw = $this->connection()->command('get', [$this->prefix(self::tokenKey($tokenHash))]);
        } catch (Throwable $e) {
            $this->failClosed('getTokenPayload', $e);
        }

        if (!is_string($raw) || $raw === '') {
            return null;
        }

        $decoded = json_decode($raw, true);
        if (!is_array($decoded) || !isset($decoded['user_id'], $decoded['session_version'])) {
            return null;
        }

        return [
            'user_id' => (int) $decoded['user_id'],
            'session_version' => (int) $decoded['session_version'],
            'issued_at' => (int) ($decoded['issued_at'] ?? 0),
            'ip' => (string) ($decoded['ip'] ?? ''),
            'ua' => (string) ($decoded['ua'] ?? ''),
        ];
    }

    /**
     * 当有效令牌剩余寿命低于阈值（默认 12h）时刷新至完整 24h，并同步刷新 ZSET 活跃索引与清理过期成员。
     */
    public function refreshTokenIfNeeded(string $tokenHash, int $userId): bool
    {
        $tokenKey = $this->prefix(self::tokenKey($tokenHash));

        try {
            $conn = $this->connection();
            $remaining = (int) $conn->command('ttl', [$tokenKey]);
            if ($remaining <= 0 || $remaining >= $this->refreshThreshold) {
                return false;
            }

            $now = $this->now();
            $expireAt = $now + $this->tokenTtl;
            $indexKey = $this->prefix(self::userTokensKey($userId));

            $conn->command('expire', [$tokenKey, $this->tokenTtl]);
            $conn->command('zadd', [$indexKey, (float) $expireAt, $tokenHash]);
            $conn->command('zremrangebyscore', [$indexKey, '-inf', (string) $now]);
            $conn->command('expire', [$indexKey, $this->tokenTtl + self::INDEX_TTL_BUFFER]);

            return true;
        } catch (Throwable $e) {
            $this->failClosed('refreshTokenIfNeeded', $e);
        }
    }

    /**
     * 精准吊销当前单端令牌并同步从 ZSET 索引中移除，顺带清理已过期成员。
     */
    public function revokeSingleToken(string $tokenHash, int $userId): void
    {
        $tokenKey = $this->prefix(self::tokenKey($tokenHash));
        $indexKey = $this->prefix(self::userTokensKey($userId));

        try {
            $conn = $this->connection();
            $conn->command('del', [[$tokenKey]]);
            $conn->command('zrem', [$indexKey, $tokenHash]);
            $conn->command('zremrangebyscore', [$indexKey, '-inf', (string) $this->now()]);
        } catch (Throwable $e) {
            $this->failClosed('revokeSingleToken', $e);
        }
    }

    /**
     * 同步全量吊销目标账号的全部活跃会话并失效权限缓存（失败抛 503，绝不静默成功）。
     */
    public function revokeAllForUser(int $userId): void
    {
        $indexKey = $this->prefix(self::userTokensKey($userId));
        $ctxKey = $this->prefix(self::userContextKey($userId));

        try {
            $conn = $this->connection();
            $rawHashes = $conn->command('zrange', [$indexKey, 0, -1]);
            $keysToDelete = [$indexKey, $ctxKey];
            if (is_array($rawHashes)) {
                foreach ($rawHashes as $hash) {
                    $strHash = (string) $hash;
                    if ($strHash !== '') {
                        $keysToDelete[] = $this->prefix(self::tokenKey($strHash));
                    }
                }
            }
            $conn->command('del', [$keysToDelete]);
        } catch (Throwable $e) {
            $this->failClosed('revokeAllForUser', $e);
        }
    }

    /**
     * 读取用户权限与会话版本缓存快照；未命中返回 null。
     *
     * @return UserContextCache|null
     */
    public function getUserContext(int $userId): ?array
    {
        try {
            $raw = $this->connection()->command('get', [$this->prefix(self::userContextKey($userId))]);
        } catch (Throwable $e) {
            $this->failClosed('getUserContext', $e);
        }

        if (!is_string($raw) || $raw === '') {
            return null;
        }

        $decoded = json_decode($raw, true);
        if (!is_array($decoded) || !isset($decoded['status'], $decoded['session_version'])) {
            return null;
        }

        $permissions = [];
        if (isset($decoded['permissions']) && is_array($decoded['permissions'])) {
            foreach ($decoded['permissions'] as $perm) {
                if (is_string($perm) && $perm !== '') {
                    $permissions[] = $perm;
                }
            }
        }

        /** @var array<string, mixed> $dataScope */
        $dataScope = isset($decoded['data_scope']) && is_array($decoded['data_scope'])
            ? $decoded['data_scope']
            : [];

        return [
            'status' => (int) $decoded['status'],
            'is_super_admin' => (bool) ($decoded['is_super_admin'] ?? false),
            'session_version' => (int) $decoded['session_version'],
            'rbac_version' => isset($decoded['rbac_version']) ? (int) $decoded['rbac_version'] : 0,
            'dept_id' => isset($decoded['dept_id']) ? (int) $decoded['dept_id'] : null,
            'permissions' => $permissions,
            'data_scope' => $dataScope,
        ];
    }

    /**
     * 写入用户权限与会话版本缓存快照。
     *
     * @param UserContextCache $context
     */
    public function putUserContext(int $userId, array $context): void
    {
        try {
            $encoded = json_encode($context, JSON_THROW_ON_ERROR);
            $this->connection()->command('setex', [
                $this->prefix(self::userContextKey($userId)),
                $this->ctxTtl,
                $encoded,
            ]);
        } catch (Throwable $e) {
            $this->failClosed('putUserContext', $e);
        }
    }

    /**
     * 仅失效用户权限与状态上下文缓存（不踢在线会话）。
     */
    public function invalidateUserContext(int $userId): void
    {
        try {
            $this->connection()->command('del', [[$this->prefix(self::userContextKey($userId))]]);
        } catch (Throwable $e) {
            $this->failClosed('invalidateUserContext', $e);
        }
    }

    public static function tokenKey(string $tokenHash): string
    {
        return 'auth:token:' . $tokenHash;
    }

    public static function userTokensKey(int $userId): string
    {
        return 'auth:user_tokens:' . $userId;
    }

    public static function userContextKey(int $userId): string
    {
        return 'auth:ctx:' . $userId;
    }

    private function connection(): Connection
    {
        return $this->redis ?? SupportRedis::connection('default');
    }

    private function prefix(string $key): string
    {
        return $this->keyPrefix . $key;
    }

    private function now(): int
    {
        return $this->clock !== null ? ($this->clock)() : time();
    }

    private function failClosed(string $operation, Throwable $exception): never
    {
        try {
            if (Config::get('log.default') !== null) {
                Log::error('Redis session store operation failed.', [
                    'operation' => $operation,
                    'request_id' => RequestId::current(),
                    'exception_class' => $exception::class,
                    'message' => $exception->getMessage(),
                ]);
            }
        } catch (Throwable) {
            // 避免次级日志异常掩盖核心 503 响应
        }

        throw new ServiceUnavailableException('Session store is temporarily unavailable', 50300, $exception);
    }
}
