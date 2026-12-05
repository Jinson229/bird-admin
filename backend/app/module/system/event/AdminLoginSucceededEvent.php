<?php

declare(strict_types=1);

namespace app\module\system\event;

/**
 * 管理员登录成功事件契约，在数据库提交后派发，供运维审计等模块按单向依赖订阅。
 * 绝不携带明文密码或明文令牌。
 */
final class AdminLoginSucceededEvent
{
    private int $userId;

    private string $username;

    private string $clientIp;

    private string $userAgent;

    private ?string $requestId;

    private string $occurredAt;

    public function __construct(
        int $userId,
        string $username,
        string $clientIp,
        string $userAgent,
        ?string $requestId,
        string $occurredAt,
    ) {
        $this->userId = $userId;
        $this->username = $username;
        $this->clientIp = $clientIp;
        $this->userAgent = $userAgent;
        $this->requestId = $requestId;
        $this->occurredAt = $occurredAt;
    }

    public function userId(): int
    {
        return $this->userId;
    }

    public function username(): string
    {
        return $this->username;
    }

    public function clientIp(): string
    {
        return $this->clientIp;
    }

    public function userAgent(): string
    {
        return $this->userAgent;
    }

    public function requestId(): ?string
    {
        return $this->requestId;
    }

    public function occurredAt(): string
    {
        return $this->occurredAt;
    }
}
