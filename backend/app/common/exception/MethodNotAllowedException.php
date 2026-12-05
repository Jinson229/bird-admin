<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 路由存在但不允许当前 HTTP 方法异常（HTTP 405）。
 */
final class MethodNotAllowedException extends BusinessException
{
    public function __construct(
        string $message = 'Method not allowed',
        int $errorCode = 40500,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 405, null, $previous);
    }
}
