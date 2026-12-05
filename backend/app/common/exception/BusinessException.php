<?php

declare(strict_types=1);

namespace app\common\exception;

use RuntimeException;
use Throwable;

/**
 * 业务异常基类，携带统一错误码、HTTP 状态码与可选字段级 errors 明细，由全局 Handler 渲染为标准 JSON 信封。
 */
class BusinessException extends RuntimeException
{
    private int $errorCode;

    private int $httpStatus;

    /** @var array<string, list<string>>|null */
    private ?array $errors;

    /**
     * @param array<string, list<string>>|null $errors
     */
    public function __construct(
        string $message = 'Business error',
        int $errorCode = 40000,
        int $httpStatus = 400,
        ?array $errors = null,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, $previous);
        $this->errorCode = $errorCode;
        $this->httpStatus = $httpStatus;
        $this->errors = $errors;
    }

    public function errorCode(): int
    {
        return $this->errorCode;
    }

    public function httpStatus(): int
    {
        return $this->httpStatus;
    }

    /**
     * @return array<string, list<string>>|null
     */
    public function errors(): ?array
    {
        return $this->errors;
    }
}
