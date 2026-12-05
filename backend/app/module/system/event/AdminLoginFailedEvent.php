<?php

declare(strict_types=1);

namespace app\module\system\event;

/**
 * 管理员登录失败事件契约（含凭证错误、账号禁用、并发冲突或触发 429 限流）。
 * 派发期异常由发布方隔离，不得影响预期 401/429 认证响应。
 */
final class AdminLoginFailedEvent
{
    private string $username;

    private string $reason;

    private string $clientIp;

    private string $userAgent;

    private ?string $requestId;

    private string $occurredAt;

    public function __construct(
        string $username,
        string $reason,
        string $clientIp,
        string $userAgent,
        ?string $requestId,
        string $occurredAt,
    ) {
        $this->username = $username;
        $this->reason = $reason;
        $this->clientIp = $clientIp;
        $this->userAgent = $userAgent;
        $this->requestId = $requestId;
        $this->occurredAt = $occurredAt;
    }

    public function username(): string
    {
        return $this->username;
    }

    public function reason(): string
    {
        return $this->reason;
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
