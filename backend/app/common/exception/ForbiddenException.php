<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 权限码或数据范围不足异常（HTTP 403）。
 */
final class ForbiddenException extends BusinessException
{
    public function __construct(
        string $message = 'Forbidden',
        int $errorCode = 40300,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 403, null, $previous);
    }
}
