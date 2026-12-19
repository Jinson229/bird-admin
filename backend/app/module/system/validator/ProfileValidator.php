<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\BaseValidator;

/**
 * 个人中心基础资料更新校验器：
 * 仅校验并提取 nickname、email、phone 与 remark（自我简介），前置拦截 email/phone 空串以守住显式 null 语义，
 * 并显式忽略任何夹带的特权字段（如 username/status/dept_id/role_ids/is_super_admin/session_version）。
 */
final class ProfileValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'nickname' => ['required', 'string', 'min:1', 'max:64'],
        'email' => ['nullable', 'string', 'email', 'max:128'],
        'phone' => ['nullable', 'string', 'regex:/^[0-9+\-\s]{6,32}$/'],
        'remark' => ['nullable', 'string', 'max:255'],
    ];

    /**
     * 校验个人基础资料输入并保留可选字段显式传键标记（区分未传保原值与显式传 null 清空）。
     *
     * @param array<string, mixed> $input
     * @return array{
     *     nickname: string,
     *     has_email: bool,
     *     email: string|null,
     *     has_phone: bool,
     *     phone: string|null,
     *     has_remark: bool,
     *     remark: string
     * }
     */
    public static function validateUpdate(array $input): array
    {
        $prepared = [];
        foreach (['nickname', 'email', 'phone', 'remark'] as $field) {
            if (!array_key_exists($field, $input)) {
                continue;
            }
            $value = $input[$field];
            $prepared[$field] = is_string($value) ? trim($value) : $value;
        }

        /** @var array<string, list<string>> $extraErrors */
        $extraErrors = [];
        foreach (['email', 'phone'] as $nullableField) {
            if (array_key_exists($nullableField, $prepared) && $prepared[$nullableField] === '') {
                $fieldLabel = Translator::trans('attributes.' . $nullableField, [], 'system_validation');
                $extraErrors[$nullableField][] = Translator::trans(
                    'custom_rules.nullable_field_no_empty_string',
                    ['field' => $fieldLabel],
                    'system_validation'
                );
            }
        }

        try {
            $validated = self::make($prepared)->validate();
        } catch (ValidationException $e) {
            $merged = $e->errors() ?? [];
            foreach ($extraErrors as $field => $messages) {
                $merged[$field] = array_merge($merged[$field] ?? [], $messages);
            }
            $firstGroup = reset($merged);
            $firstMessage = is_array($firstGroup) && isset($firstGroup[0]) ? $firstGroup[0] : $e->getMessage();

            throw new ValidationException($firstMessage, $merged, $e->errorCode(), $e);
        }

        if ($extraErrors !== []) {
            $firstGroup = reset($extraErrors);

            throw new ValidationException($firstGroup[0], $extraErrors);
        }

        return [
            'nickname' => (string) $validated['nickname'],
            'has_email' => array_key_exists('email', $input),
            'email' => isset($validated['email']) ? (string) $validated['email'] : null,
            'has_phone' => array_key_exists('phone', $input),
            'phone' => isset($validated['phone']) ? (string) $validated['phone'] : null,
            'has_remark' => array_key_exists('remark', $input),
            'remark' => isset($validated['remark']) ? (string) $validated['remark'] : '',
        ];
    }
}
