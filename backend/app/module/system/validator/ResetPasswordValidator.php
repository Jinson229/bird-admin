<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\validation\BaseValidator;

/**
 * 管理员重置目标账号密码入参校验器（new_password + new_password_confirmation）。
 */
final class ResetPasswordValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'new_password' => ['required', 'string', 'min:8', 'max:64', 'confirmed'],
        'new_password_confirmation' => ['required', 'string', 'max:64'],
    ];

    /**
     * @param array<string, mixed> $input
     * @return array{new_password: string}
     */
    public static function validateInput(array $input): array
    {
        $validated = self::make($input)->validate();

        return [
            'new_password' => (string) $validated['new_password'],
        ];
    }
}
