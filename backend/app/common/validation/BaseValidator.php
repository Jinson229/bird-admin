<?php

declare(strict_types=1);

namespace app\common\validation;

use app\common\exception\ValidationException;
use Webman\Validation\Validator;

/**
 * 独立校验器基类，适配 webman/validation 并在校验失败时统一抛出带字段级明细的 HTTP 422 ValidationException。
 */
abstract class BaseValidator extends Validator
{
    /**
     * @return array<string, mixed>
     */
    public function validate(): array
    {
        $validator = $this->toIlluminate();
        if ($validator->fails()) {
            $messageBag = $validator->errors();
            $firstMessage = $messageBag->first();
            $message = $firstMessage !== '' ? $firstMessage : 'Validation failed';

            /** @var array<string, list<string>> $errors */
            $errors = [];
            foreach ($messageBag->toArray() as $field => $messages) {
                $normalized = [];
                foreach ($messages as $item) {
                    $normalized[] = (string) $item;
                }
                $errors[(string) $field] = $normalized;
            }

            throw new ValidationException($message, $errors);
        }

        return $validator->validated();
    }
}
