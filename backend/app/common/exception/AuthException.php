<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 未认证或凭证失效异常（HTTP 401）。
 */
final class AuthException extends BusinessException
{
    public function __construct(
        string $message = 'Unauthorized',
        int $errorCode = 40100,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 401, null, $previous);
    }
}
