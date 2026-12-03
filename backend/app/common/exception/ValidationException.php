<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

final class ValidationException extends BusinessException
{
    /**
     * @param array<string, list<string>> $errors
     */
    public function __construct(
        string $message = 'Validation failed',
        array $errors = [],
        int $errorCode = 42200,
        ?Throwable $previous = null,
    ) {
        parent::__construct($message, $errorCode, 422, $errors, $previous);
    }
}
