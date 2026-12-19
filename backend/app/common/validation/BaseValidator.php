<?php

declare(strict_types=1);

namespace app\common\validation;

use app\common\exception\ValidationException;
use app\common\i18n\RequestLocale;
use app\common\i18n\Translator;
use Illuminate\Validation\Validator as IlluminateValidator;
use Webman\Validation\Validator;

/**
 * 独立校验器基类，适配 webman/validation 并按当前请求语言解析隔离的只读校验工厂，
 * 在校验失败时统一抛出带本地化字段级明细的 HTTP 422 ValidationException。
 */
abstract class BaseValidator extends Validator
{
    private ?IlluminateValidator $localizedValidator = null;

    private ?string $localizedValidatorKey = null;

    public function toIlluminate(): IlluminateValidator
    {
        $locale = RequestLocale::current();
        $cacheKey = $locale . '|' . ($this->scene() ?? '');
        if ($this->localizedValidator !== null && $this->localizedValidatorKey === $cacheKey) {
            return $this->localizedValidator;
        }

        $factory = LocalizedValidationFactory::forLocale($locale);
        $this->localizedValidator = $factory->make(
            $this->data(),
            $this->rules(),
            $this->messages(),
            $this->attributes()
        );
        $this->localizedValidatorKey = $cacheKey;

        return $this->localizedValidator;
    }

    /**
     * @return array<string, mixed>
     */
    public function validate(): array
    {
        $validator = $this->toIlluminate();
        if ($validator->fails()) {
            $messageBag = $validator->errors();
            $firstMessage = $messageBag->first();
            $message = $firstMessage !== ''
                ? $firstMessage
                : Translator::trans('http.validation_failed');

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
