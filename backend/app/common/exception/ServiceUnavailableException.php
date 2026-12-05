<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 依赖基础设施（如会话存储 Redis）暂不可用异常（HTTP 503）。
 */
final class ServiceUnavailableException extends BusinessException
{
    public function __construct(
        string $message = 'Service temporarily unavailable',
        int $errorCode = 50300,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 503, null, $previous);
    }
}
