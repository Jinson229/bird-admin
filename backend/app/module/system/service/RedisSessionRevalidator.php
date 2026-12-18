<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\SessionRevalidatorInterface;
use app\common\exception\AuthException;
use support\Container;

/**
 * 基于 RedisSessionStore 与 RbacResolver 的长连接只读会话有效性复核器：
 * - 核验令牌仍存在、所属 userId 与 session_version 一致且账号处于启用态；
 * - 严禁调用 refreshTokenIfNeeded()，防止 SSE 挂机心跳无限延长 24 小时自然过期窗口；
 * - 底层 Redis/数据库不可用时让 ServiceUnavailableException 原样抛出，交由 SSE 基座 fail-closed 关闭连接。
 */
final class RedisSessionRevalidator implements SessionRevalidatorInterface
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

    public function isSessionActive(
        int|string $userId,
        string $tokenHash,
        ?int $expectedSessionVersion = null,
    ): bool {
        $normalizedHash = trim($tokenHash);
        if ($normalizedHash === '') {
            return false;
        }

        $store = $this->resolveStore();
        $tokenPayload = $store->getTokenPayload($normalizedHash);
        if ($tokenPayload === null) {
            return false;
        }

        if ((string) $tokenPayload['user_id'] !== (string) $userId) {
            return false;
        }

        if ($expectedSessionVersion !== null && $tokenPayload['session_version'] !== $expectedSessionVersion) {
            return false;
        }

        try {
            $this->resolveRbacResolver()->withStableUserContext(
                $tokenPayload['user_id'],
                static fn(): bool => true,
                $store,
                $tokenPayload['session_version']
            );
        } catch (AuthException) {
            return false;
        }

        return true;
    }

    private function resolveStore(): RedisSessionStore
    {
        if ($this->sessionStore !== null) {
            return $this->sessionStore;
        }

        /** @var RedisSessionStore $resolved */
        $resolved = Container::get(RedisSessionStore::class);

        return $resolved;
    }

    private function resolveRbacResolver(): RbacResolver
    {
        if ($this->rbacResolver !== null) {
            return $this->rbacResolver;
        }

        /** @var RbacResolver $resolved */
        $resolved = Container::get(RbacResolver::class);

        return $resolved;
    }
}
