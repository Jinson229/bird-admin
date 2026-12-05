<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 业务状态或唯一约束冲突异常（HTTP 409）。
 */
final class ConflictException extends BusinessException
{
    public function __construct(
        string $message = 'Resource conflict',
        int $errorCode = 40900,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 409, null, $previous);
    }
}
