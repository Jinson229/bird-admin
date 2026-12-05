<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 目标资源不存在异常（HTTP 404）。
 */
final class NotFoundException extends BusinessException
{
    public function __construct(
        string $message = 'Resource not found',
        int $errorCode = 40400,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 404, null, $previous);
    }
}
