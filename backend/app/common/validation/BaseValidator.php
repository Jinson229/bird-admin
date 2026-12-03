<?php

declare(strict_types=1);

namespace app\common\validation;

use app\common\exception\ValidationException;
use Webman\Validation\Validator;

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
