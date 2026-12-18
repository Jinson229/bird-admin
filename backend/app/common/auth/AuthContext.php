<?php

declare(strict_types=1);

namespace app\common\auth;

use Webman\Context;

/**
 * 当前请求的认证身份上下文，仅绑定在 Webman\Context 请求生命周期内，
 * 请求结束后自动销毁以保证 Workerman 常驻内存下跨请求隔离。
 */
final class AuthContext
{
    public const string CONTEXT_KEY = 'bird.auth_context';

    private int|string $userId;

    /** @var list<string> */
    private array $permissions;

    /** @var array<string, mixed> */
    private array $dataScope;

    private bool $isSuperAdmin;

    private ?string $tokenHash;

    private ?int $sessionVersion;

    /**
     * @param list<string> $permissions
     * @param array<string, mixed> $dataScope
     */
    public function __construct(
        int|string $userId,
        array $permissions = [],
        array $dataScope = [],
        bool $isSuperAdmin = false,
        ?string $tokenHash = null,
        ?int $sessionVersion = null,
    ) {
        $this->userId = $userId;
        $this->permissions = array_values(array_unique($permissions));
        $this->dataScope = $dataScope;
        $this->isSuperAdmin = $isSuperAdmin;
        $this->tokenHash = $tokenHash !== null && trim($tokenHash) !== '' ? trim($tokenHash) : null;
        $this->sessionVersion = $sessionVersion;
    }

    public function userId(): int|string
    {
        return $this->userId;
    }

    /**
     * @return list<string>
     */
    public function permissions(): array
    {
        return $this->permissions;
    }

    /**
     * 判断当前身份是否具备指定权限码；超级管理员直接放行。
     */
    public function hasPermission(string $permissionCode): bool
    {
        if ($this->isSuperAdmin) {
            return true;
        }

        return in_array($permissionCode, $this->permissions, true);
    }

    /**
     * @return array<string, mixed>
     */
    public function dataScope(): array
    {
        return $this->dataScope;
    }

    public function isSuperAdmin(): bool
    {
        return $this->isSuperAdmin;
    }

    /**
     * 返回当前请求所使用的会话令牌哈希（供单端退出登录精准吊销当前会话）。
     */
    public function tokenHash(): ?string
    {
        return $this->tokenHash;
    }

    /**
     * 返回当前会话令牌签发时对应的持久化 session_version（供 SSE 长连接版本边界防误伤）。
     */
    public function sessionVersion(): ?int
    {
        return $this->sessionVersion;
    }

    public static function bind(self $context): void
    {
        Context::set(self::CONTEXT_KEY, $context);
    }

    public static function current(): ?self
    {
        $value = Context::get(self::CONTEXT_KEY);

        return $value instanceof self ? $value : null;
    }
}
