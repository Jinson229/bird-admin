<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\BaseValidator;

/**
 * 管理员登录入参校验器：校验必填字段并对 username 去空白及统一转小写规范化。
 */
final class LoginValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'username' => ['required', 'string', 'max:64'],
        'password' => ['required', 'string', 'max:128'],
    ];

    /**
     * @param array<string, mixed> $input
     * @return array{username: string, password: string}
     */
    public static function validateInput(array $input): array
    {
        $prepared = $input;
        if (isset($prepared['username']) && is_string($prepared['username'])) {
            $prepared['username'] = trim($prepared['username']);
        }

        $validated = self::make($prepared)->validate();
        $username = strtolower((string) $validated['username']);
        $password = (string) $validated['password'];

        if ($username === '') {
            $message = Translator::trans('custom_rules.username_required', [], 'system_validation');

            throw new ValidationException($message, [
                'username' => [$message],
            ]);
        }

        return [
            'username' => $username,
            'password' => $password,
        ];
    }
}
