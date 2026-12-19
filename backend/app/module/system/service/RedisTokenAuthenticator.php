<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\exception\AuthException;
use app\common\i18n\Translator;
use support\Container;
use Throwable;
use Webman\Http\Request;

/**
 * 基于 Redis 会话存储、数据库权威 session_version 与全局 rbac_version 的有状态 Bearer Token 认证器。
 * 每次鉴权均核对数据库最新 status、session_version 与全局 rbac_version：
 * - status / session_version 失效直接拒绝返回 401；
 * - rbac_version 变化或缓存缺失时立即回源 RbacResolver 重算真实 permissions 与 5 档 data_scope 并回写缓存，
 *   实现毫秒级权限更新生效且不踢人下线。
 */
final class RedisTokenAuthenticator implements AuthenticatorInterface
{
    private ?RedisSessionStore $sessionStore;

    private ?RbacResolver $rbacResolver;

    public function __construct(
        ?RedisSessionStore $sessionStore = null,
        ?RbacResolver $rbacResolver = null,
    ) {
        $this->sessionStore = $sessionStore;
        $this->rbacResolver = $rbacResolver;
    }

    public function authenticate(Request $request): AuthContext
    {
        $plainToken = self::extractBearerToken($request);
        if ($plainToken === null) {
            throw new AuthException(Translator::trans('auth.authentication_required'));
        }

        $store = $this->resolveStore();
        $tokenHash = hash('sha256', $plainToken);
        $tokenPayload = $store->getTokenPayload($tokenHash);
        if ($tokenPayload === null) {
            throw new AuthException(Translator::trans('auth.invalid_or_expired_token', [], 'system'));
        }

        $userId = $tokenPayload['user_id'];
        try {
            $auth = $this->resolveRbacResolver()->withStableUserContext(
                $userId,
                static fn(array $row, array $context): AuthContext => new AuthContext(
                    $userId,
                    $context['permissions'],
                    $context['data_scope'],
                    $context['is_super_admin'],
                    $tokenHash,
                    $tokenPayload['session_version']
                ),
                $store,
                $tokenPayload['session_version']
            );
        } catch (AuthException $e) {
            $this->bestEffortInvalidateContext($store, $userId);
            throw $e;
        }
        $store->refreshTokenIfNeeded($tokenHash, $userId);

        return $auth;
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

    private function resolveRbacResolver(): RbacResolver
    {
        if ($this->rbacResolver !== null) {
            return $this->rbacResolver;
        }

        $resolved = Container::get(RbacResolver::class);

        return $resolved instanceof RbacResolver ? $resolved : new RbacResolver();
    }
}
