<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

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
