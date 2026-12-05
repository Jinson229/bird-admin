<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\validation\BaseValidator;

/**
 * 当前登录账号修改个人密码入参校验器。
 */
final class ChangePasswordValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'current_password' => ['required', 'string', 'max:128'],
        'new_password' => ['required', 'string', 'min:8', 'max:64', 'confirmed'],
        'new_password_confirmation' => ['required', 'string', 'max:64'],
    ];

    /**
     * @param array<string, mixed> $input
     * @return array{current_password: string, new_password: string}
     */
    public static function validateInput(array $input): array
    {
        $validated = self::make($input)->validate();
        $currentPassword = (string) $validated['current_password'];
        $newPassword = (string) $validated['new_password'];

        if ($currentPassword === $newPassword) {
            throw new ValidationException('The new_password must be different from current_password.', [
                'new_password' => ['The new_password must be different from current_password.'],
            ]);
        }

        return [
            'current_password' => $currentPassword,
            'new_password' => $newPassword,
        ];
    }
}
