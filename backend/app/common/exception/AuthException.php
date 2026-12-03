<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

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
