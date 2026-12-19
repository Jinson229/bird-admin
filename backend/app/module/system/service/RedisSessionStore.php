<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\config\Env;
use app\common\exception\ServiceUnavailableException;
use app\common\exception\ValidationException;
use app\common\http\JsonSerializer;
use app\common\http\RequestId;
use app\common\i18n\Translator;
use DateTimeImmutable;
use DateTimeZone;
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
 * @phpstan-type ActiveSessionItem array{
 *     session_id: string,
 *     is_current: bool,
 *     ip: string,
 *     user_agent: string,
 *     issued_at: string|null,
 *     expires_at: string|null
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
     * 同步全量吊销目标账号的全部活跃会话并失效权限缓存（失败抛 503，绝不静默成功），
     * 返回本次实际清理的旧令牌哈希列表供 SSE 精准控制断开。
     *
     * @return list<string>
     */
    public function revokeAllForUser(int $userId): array
    {
        $indexKey = $this->prefix(self::userTokensKey($userId));
        $ctxKey = $this->prefix(self::userContextKey($userId));

        try {
            $conn = $this->connection();
            $rawHashes = $conn->command('zrange', [$indexKey, 0, -1]);
            $keysToDelete = [$indexKey, $ctxKey];
            $revokedHashes = [];
            if (is_array($rawHashes)) {
                foreach ($rawHashes as $hash) {
                    $strHash = (string) $hash;
                    if ($strHash !== '') {
                        $keysToDelete[] = $this->prefix(self::tokenKey($strHash));
                        $revokedHashes[] = $strHash;
                    }
                }
            }
            $conn->command('del', [$keysToDelete]);

            return $revokedHashes;
        } catch (Throwable $e) {
            $this->failClosed('revokeAllForUser', $e);
        }
    }

    /**
     * 基于原始 token_hash 生成不可逆的 32 位十六进制派生会话标识，对外展示与下线定位均不暴露原始 token_hash。
     */
    public static function deriveSessionId(string $tokenHash): string
    {
        return substr(hash('sha256', 'bird-session-id:' . $tokenHash), 0, 32);
    }

    /**
     * 列出当前账号全部仍在有效期内且 session_version 匹配的活跃在线会话，顺带清理 ZSET 悬空成员。
     * 按 is_current DESC, issued_at DESC, session_id ASC 稳定排序。
     *
     * @return list<ActiveSessionItem>
     */
    public function listActiveSessions(
        int $userId,
        int $activeSessionVersion,
        ?string $currentTokenHash = null,
    ): array {
        $indexKey = $this->prefix(self::userTokensKey($userId));
        $now = $this->now();

        try {
            $conn = $this->connection();
            $conn->command('zremrangebyscore', [$indexKey, '-inf', (string) $now]);
            $rawHashes = $conn->command('zrange', [$indexKey, 0, -1]);

            if (!is_array($rawHashes) || $rawHashes === []) {
                return [];
            }

            /** @var list<array{item: ActiveSessionItem, is_current: bool, issued_ts: int, session_id: string}> $sortable */
            $sortable = [];
            foreach ($rawHashes as $rawHash) {
                $hash = (string) $rawHash;
                if ($hash === '') {
                    continue;
                }

                $tokenKey = $this->prefix(self::tokenKey($hash));
                $rawPayload = $conn->command('get', [$tokenKey]);
                $ttl = (int) $conn->command('ttl', [$tokenKey]);
                $decoded = self::decodeValidTokenPayload($rawPayload, $userId, $activeSessionVersion);

                if ($decoded === null || $ttl <= 0) {
                    $conn->command('zrem', [$indexKey, $hash]);
                    continue;
                }

                $sessionId = self::deriveSessionId($hash);
                $isCurrent = $currentTokenHash !== null && hash_equals($currentTokenHash, $hash);
                $issuedTs = $decoded['issued_at'];

                $sortable[] = [
                    'item' => [
                        'session_id' => $sessionId,
                        'is_current' => $isCurrent,
                        'ip' => $decoded['ip'],
                        'user_agent' => $decoded['ua'],
                        'issued_at' => self::formatUnixTimestamp($issuedTs),
                        'expires_at' => self::formatUnixTimestamp($now + $ttl),
                    ],
                    'is_current' => $isCurrent,
                    'issued_ts' => $issuedTs,
                    'session_id' => $sessionId,
                ];
            }

            usort($sortable, [self::class, 'compareSortableSessions']);

            $result = [];
            foreach ($sortable as $entry) {
                $result[] = $entry['item'];
            }

            return $result;
        } catch (Throwable $e) {
            $this->failClosed('listActiveSessions', $e);
        }
    }

    /**
     * 按派生 session_id 下线当前账号的其他单个在线设备；指向当前设备抛 422，不存在或非本人会话返回 false。
     */
    public function revokeSessionById(
        int $userId,
        int $activeSessionVersion,
        string $sessionId,
        ?string $currentTokenHash = null,
    ): bool {
        return $this->revokeSessionByIdReturningHash(
            $userId,
            $activeSessionVersion,
            $sessionId,
            $currentTokenHash,
        ) !== null;
    }

    /**
     * 按派生 session_id 下线当前账号的其他单个在线设备，成功时返回被吊销令牌哈希供 SSE 精准断开。
     */
    public function revokeSessionByIdReturningHash(
        int $userId,
        int $activeSessionVersion,
        string $sessionId,
        ?string $currentTokenHash = null,
    ): ?string {
        if ($currentTokenHash !== null && hash_equals(self::deriveSessionId($currentTokenHash), $sessionId)) {
            $message = Translator::trans('auth.cannot_revoke_current_session', [], 'system');

            throw new ValidationException($message, [
                'session_id' => [$message],
            ]);
        }

        $indexKey = $this->prefix(self::userTokensKey($userId));
        $now = $this->now();

        try {
            $conn = $this->connection();
            $conn->command('zremrangebyscore', [$indexKey, '-inf', (string) $now]);
            $rawHashes = $conn->command('zrange', [$indexKey, 0, -1]);

            if (!is_array($rawHashes) || $rawHashes === []) {
                return null;
            }

            foreach ($rawHashes as $rawHash) {
                $hash = (string) $rawHash;
                if ($hash === '' || !hash_equals(self::deriveSessionId($hash), $sessionId)) {
                    continue;
                }

                $tokenKey = $this->prefix(self::tokenKey($hash));
                $rawPayload = $conn->command('get', [$tokenKey]);
                $ttl = (int) $conn->command('ttl', [$tokenKey]);
                $decoded = self::decodeValidTokenPayload($rawPayload, $userId, $activeSessionVersion);

                $conn->command('del', [[$tokenKey]]);
                $conn->command('zrem', [$indexKey, $hash]);

                return $decoded !== null && $ttl > 0 ? $hash : null;
            }

            return null;
        } catch (Throwable $e) {
            $this->failClosed('revokeSessionById', $e);
        }
    }

    /**
     * 批量下线当前账号除当前设备外的全部其他在线会话并清理悬空索引，返回实际吊销的活跃会话数。
     */
    public function revokeOtherSessions(
        int $userId,
        int $activeSessionVersion,
        ?string $currentTokenHash = null,
    ): int {
        return $this->revokeOtherSessionsWithHashes(
            $userId,
            $activeSessionVersion,
            $currentTokenHash,
        )['revoked_count'];
    }

    /**
     * 批量下线当前账号除当前设备外的全部其他在线会话并清理悬空索引，返回实际吊销数与被吊销令牌哈希列表。
     * 先完成只读扫描并批量 DEL 令牌键，仅在 DEL 成功后才 ZREM 清理索引，避免中途故障导致仍有效会话丢失索引。
     *
     * @return array{revoked_count: int, token_hashes: list<string>}
     */
    public function revokeOtherSessionsWithHashes(
        int $userId,
        int $activeSessionVersion,
        ?string $currentTokenHash = null,
    ): array {
        $indexKey = $this->prefix(self::userTokensKey($userId));
        $now = $this->now();

        try {
            $conn = $this->connection();
            $conn->command('zremrangebyscore', [$indexKey, '-inf', (string) $now]);
            $rawHashes = $conn->command('zrange', [$indexKey, 0, -1]);

            if (!is_array($rawHashes) || $rawHashes === []) {
                return ['revoked_count' => 0, 'token_hashes' => []];
            }

            $revokedCount = 0;
            $keysToDelete = [];
            $hashesToRemove = [];
            foreach ($rawHashes as $rawHash) {
                $hash = (string) $rawHash;
                if ($hash === '') {
                    continue;
                }
                if ($currentTokenHash !== null && hash_equals($currentTokenHash, $hash)) {
                    continue;
                }

                $tokenKey = $this->prefix(self::tokenKey($hash));
                $rawPayload = $conn->command('get', [$tokenKey]);
                $ttl = (int) $conn->command('ttl', [$tokenKey]);
                $decoded = self::decodeValidTokenPayload($rawPayload, $userId, $activeSessionVersion);
                if ($decoded !== null && $ttl > 0) {
                    $revokedCount++;
                }

                $keysToDelete[] = $tokenKey;
                $hashesToRemove[] = $hash;
            }

            // 必须先删除令牌键，再移除 ZSET 索引成员：若 DEL 失败抛 503，所有仍有效设备保留在索引中可重试下线
            if ($keysToDelete !== []) {
                $conn->command('del', [$keysToDelete]);
            }

            foreach ($hashesToRemove as $hash) {
                $conn->command('zrem', [$indexKey, $hash]);
            }

            return [
                'revoked_count' => $revokedCount,
                'token_hashes' => $hashesToRemove,
            ];
        } catch (Throwable $e) {
            $this->failClosed('revokeOtherSessions', $e);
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

    /**
     * 解析并核验令牌元数据是否归属目标用户且会话版本有效。
     *
     * @return TokenPayload|null
     */
    private static function decodeValidTokenPayload(
        mixed $raw,
        int $expectedUserId,
        int $expectedSessionVersion,
    ): ?array {
        if (!is_string($raw) || $raw === '') {
            return null;
        }

        $decoded = json_decode($raw, true);
        if (!is_array($decoded) || !isset($decoded['user_id'], $decoded['session_version'])) {
            return null;
        }

        $userId = (int) $decoded['user_id'];
        $sessionVersion = (int) $decoded['session_version'];
        if ($userId !== $expectedUserId || $sessionVersion !== $expectedSessionVersion) {
            return null;
        }

        return [
            'user_id' => $userId,
            'session_version' => $sessionVersion,
            'issued_at' => (int) ($decoded['issued_at'] ?? 0),
            'ip' => (string) ($decoded['ip'] ?? ''),
            'ua' => (string) ($decoded['ua'] ?? ''),
        ];
    }

    /**
     * 按当前设备优先、签发时间倒序、派生 session_id 升序稳定排序。
     *
     * @param array{item: ActiveSessionItem, is_current: bool, issued_ts: int, session_id: string} $left
     * @param array{item: ActiveSessionItem, is_current: bool, issued_ts: int, session_id: string} $right
     */
    private static function compareSortableSessions(array $left, array $right): int
    {
        if ($left['is_current'] !== $right['is_current']) {
            return $left['is_current'] ? -1 : 1;
        }
        if ($left['issued_ts'] !== $right['issued_ts']) {
            return $right['issued_ts'] <=> $left['issued_ts'];
        }

        return strcmp($left['session_id'], $right['session_id']);
    }

    private static function formatUnixTimestamp(int $timestamp): ?string
    {
        if ($timestamp <= 0) {
            return null;
        }

        $dt = new DateTimeImmutable('@' . $timestamp);

        return $dt->setTimezone(new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE))->format(DateTimeImmutable::ATOM);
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

        throw new ServiceUnavailableException(Translator::trans('auth.session_store_unavailable', [], 'system'), 50300, $exception);
    }
}
