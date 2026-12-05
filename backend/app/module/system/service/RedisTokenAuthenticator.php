<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\exception\AuthException;
use app\module\system\enum\UserStatus;
use app\module\system\table\UserTable;
use support\Container;
use Throwable;
use Webman\Http\Request;

/**
 * 基于 Redis 会话存储与数据库权威 session_version 的有状态 Bearer Token 认证器。
 * 每次鉴权均以数据库当前 status 与 session_version 作为不可绕过的吊销依据，
 * Redis ctx:{uid} 仅在版本号与状态严格匹配时复用权限集合与数据范围缓存，
 * 避免 Redis 吊销失败恢复后旧缓存放行已吊销令牌。
 */
final class RedisTokenAuthenticator implements AuthenticatorInterface
{
    private ?RedisSessionStore $sessionStore;

    public function __construct(?RedisSessionStore $sessionStore = null)
    {
        $this->sessionStore = $sessionStore;
    }

    public function authenticate(Request $request): AuthContext
    {
        $plainToken = self::extractBearerToken($request);
        if ($plainToken === null) {
            throw new AuthException('Authentication required');
        }

        $store = $this->resolveStore();
        $tokenHash = hash('sha256', $plainToken);
        $tokenPayload = $store->getTokenPayload($tokenHash);
        if ($tokenPayload === null) {
            throw new AuthException('Invalid or expired access token');
        }

        $userId = $tokenPayload['user_id'];
        // 以数据库当前记录作为状态与 session_version 的唯一权威依据，禁止旧权限缓存替代吊销判断
        $authoritativeRow = UserTable::findForAuthContext($userId);
        if ($authoritativeRow === null) {
            $this->bestEffortInvalidateContext($store, $userId);

            throw new AuthException('Account does not exist');
        }

        $dbStatus = (int) ($authoritativeRow[UserTable::STATUS] ?? UserStatus::DISABLED->value);
        $dbSessionVersion = (int) ($authoritativeRow[UserTable::SESSION_VERSION] ?? 1);
        $dbIsSuperAdmin = (bool) ((int) ($authoritativeRow[UserTable::IS_SUPER_ADMIN] ?? 0));
        $dbDeptId = isset($authoritativeRow[UserTable::DEPT_ID]) ? (int) $authoritativeRow[UserTable::DEPT_ID] : null;

        if ($dbStatus !== UserStatus::ENABLED->value || $tokenPayload['session_version'] !== $dbSessionVersion) {
            $this->bestEffortInvalidateContext($store, $userId);

            throw new AuthException('Session has been revoked');
        }

        $userContext = $this->resolveVersionedPermissionsContext(
            $store,
            $userId,
            $dbStatus,
            $dbIsSuperAdmin,
            $dbSessionVersion,
            $dbDeptId
        );

        $store->refreshTokenIfNeeded($tokenHash, $userId);

        return new AuthContext(
            $userId,
            $userContext['permissions'],
            $userContext['data_scope'],
            $dbIsSuperAdmin,
            $tokenHash
        );
    }

    /**
     * 仅接受标准的 Authorization: Bearer <token> 请求头格式。
     */
    public static function extractBearerToken(Request $request): ?string
    {
        $header = $request->header('Authorization');
        if (!is_string($header)) {
            return null;
        }

        $trimmed = trim($header);
        if (!str_starts_with($trimmed, 'Bearer ') && !str_starts_with($trimmed, 'bearer ')) {
            return null;
        }

        $token = trim(substr($trimmed, 7));

        return $token !== '' ? $token : null;
    }

    /**
     * 仅当缓存的 status、is_super_admin 与 session_version 与数据库权威值完全一致时复用缓存权限集合，
     * 否则立即按数据库最新值重建并覆盖回写缓存。
     *
     * @return array{
     *     status: int,
     *     is_super_admin: bool,
     *     session_version: int,
     *     dept_id: int|null,
     *     permissions: list<string>,
     *     data_scope: array<string, mixed>
     * }
     */
    private function resolveVersionedPermissionsContext(
        RedisSessionStore $store,
        int $userId,
        int $dbStatus,
        bool $dbIsSuperAdmin,
        int $dbSessionVersion,
        ?int $dbDeptId,
    ): array {
        $cached = $store->getUserContext($userId);
        if (
            $cached !== null
            && $cached['session_version'] === $dbSessionVersion
            && $cached['status'] === $dbStatus
            && $cached['is_super_admin'] === $dbIsSuperAdmin
            && $cached['dept_id'] === $dbDeptId
        ) {
            return $cached;
        }

        $rebuilt = [
            'status' => $dbStatus,
            'is_super_admin' => $dbIsSuperAdmin,
            'session_version' => $dbSessionVersion,
            'dept_id' => $dbDeptId,
            // 第一阶段尚无角色/菜单表，普通管理员权限集合为空；超级管理员经 AuthContext::hasPermission() 放行
            'permissions' => [],
            'data_scope' => $dbIsSuperAdmin ? ['all' => true] : [],
        ];

        $store->putUserContext($userId, $rebuilt);

        return $rebuilt;
    }

    private function bestEffortInvalidateContext(RedisSessionStore $store, int $userId): void
    {
        try {
            $store->invalidateUserContext($userId);
        } catch (Throwable) {
            // 清理过期缓存失败不得掩盖本次 401 吊销拒绝响应
        }
    }

    private function resolveStore(): RedisSessionStore
    {
        if ($this->sessionStore !== null) {
            return $this->sessionStore;
        }

        $resolved = Container::get(RedisSessionStore::class);
        if ($resolved instanceof RedisSessionStore) {
            return $resolved;
        }

        return new RedisSessionStore();
    }
}
