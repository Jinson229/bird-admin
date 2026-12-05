<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 请求频率触发限流锁定异常（HTTP 429）。
 */
final class TooManyRequestsException extends BusinessException
{
    public function __construct(
        string $message = 'Too many requests',
        int $errorCode = 42900,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 429, null, $previous);
    }
}
