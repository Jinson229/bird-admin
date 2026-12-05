<?php

declare(strict_types=1);

namespace app\common\exception;

use Throwable;

/**
 * 请求参数校验失败异常（HTTP 422），附带按字段归类的 errors 明细。
 */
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
