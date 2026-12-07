<?php

declare(strict_types=1);

namespace app\common\event;

/**
 * HTTP 操作审计完成事件（Layer 0 全局事件契约）：
 * 由 OperationAuditMiddleware 在下游响应返回、主业务事务已结束之后非阻断派发，
 * 供 ops 等模块按单向依赖订阅落库，保证 common 层零反向依赖业务模块。
 */
final class HttpOperationCompletedEvent
{
    private ?int $userId;

    private string $username;

    private string $method;

    private string $path;

    private ?string $routeName;

    private ?string $permissionCode;

    private string $actionLabel;

    private ?string $requestQuery;

    private ?string $requestBody;

    private int $httpStatus;

    private int $responseCode;

    private string $errorMessage;

    private int $durationMs;

    private string $clientIp;

    private string $userAgent;

    private ?string $requestId;

    private string $createdAt;

    public function __construct(
        ?int $userId,
        string $username,
        string $method,
        string $path,
        ?string $routeName,
        ?string $permissionCode,
        string $actionLabel,
        ?string $requestQuery,
        ?string $requestBody,
        int $httpStatus,
        int $responseCode,
        string $errorMessage,
        int $durationMs,
        string $clientIp,
        string $userAgent,
        ?string $requestId,
        string $createdAt,
    ) {
        $this->userId = $userId;
        $this->username = $username;
        $this->method = $method;
        $this->path = $path;
        $this->routeName = $routeName;
        $this->permissionCode = $permissionCode;
        $this->actionLabel = $actionLabel;
        $this->requestQuery = $requestQuery;
        $this->requestBody = $requestBody;
        $this->httpStatus = $httpStatus;
        $this->responseCode = $responseCode;
        $this->errorMessage = $errorMessage;
        $this->durationMs = max(0, $durationMs);
        $this->clientIp = $clientIp;
        $this->userAgent = $userAgent;
        $this->requestId = $requestId;
        $this->createdAt = $createdAt;
    }

    public function userId(): ?int
    {
        return $this->userId;
    }

    public function username(): string
    {
        return $this->username;
    }

    public function method(): string
    {
        return $this->method;
    }

    public function path(): string
    {
        return $this->path;
    }

    public function routeName(): ?string
    {
        return $this->routeName;
    }

    public function permissionCode(): ?string
    {
        return $this->permissionCode;
    }

    public function actionLabel(): string
    {
        return $this->actionLabel;
    }

    public function requestQuery(): ?string
    {
        return $this->requestQuery;
    }

    public function requestBody(): ?string
    {
        return $this->requestBody;
    }

    public function httpStatus(): int
    {
        return $this->httpStatus;
    }

    public function responseCode(): int
    {
        return $this->responseCode;
    }

    public function errorMessage(): string
    {
        return $this->errorMessage;
    }

    public function durationMs(): int
    {
        return $this->durationMs;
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

    public function createdAt(): string
    {
        return $this->createdAt;
    }
}
