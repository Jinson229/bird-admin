<?php

declare(strict_types=1);

namespace app\common\auth;

use Webman\Context;

final class AuthContext
{
    public const string CONTEXT_KEY = 'bird.auth_context';

    private int|string $userId;

    /** @var list<string> */
    private array $permissions;

    /** @var array<string, mixed> */
    private array $dataScope;

    private bool $isSuperAdmin;

    /**
     * @param list<string> $permissions
     * @param array<string, mixed> $dataScope
     */
    public function __construct(
        int|string $userId,
        array $permissions = [],
        array $dataScope = [],
        bool $isSuperAdmin = false,
    ) {
        $this->userId = $userId;
        $this->permissions = array_values(array_unique($permissions));
        $this->dataScope = $dataScope;
        $this->isSuperAdmin = $isSuperAdmin;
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
