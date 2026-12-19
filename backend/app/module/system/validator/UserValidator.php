<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\BaseValidator;
use app\module\system\enum\UserStatus;

/**
 * 管理员创建与编辑校验器：直接复用 webman/validation 原生 $rules 与 $scenes（create / update），
 * 并前置拦截 email/phone/dept_id 显式空字符串 "" 或非正整数以守住显式 null 语义。
 */
final class UserValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'username' => ['required', 'string', 'regex:/^[A-Za-z0-9_-]{3,64}$/'],
        'password' => ['required', 'string', 'min:8', 'max:64'],
        'nickname' => ['required', 'string', 'min:1', 'max:64'],
        'dept_id' => ['nullable', 'integer', 'min:1'],
        'email' => ['nullable', 'string', 'email', 'max:128'],
        'phone' => ['nullable', 'string', 'regex:/^[0-9+\-\s]{6,32}$/'],
        'remark' => ['nullable', 'string', 'max:255'],
        'status' => ['required', 'integer', 'in:0,1'],
    ];

    /** @var array<string, list<string>> */
    protected array $scenes = [
        'create' => ['username', 'password', 'nickname', 'dept_id', 'email', 'phone', 'remark', 'status'],
        'update' => ['nickname', 'dept_id', 'email', 'phone', 'remark', 'status'],
    ];

    /**
     * 执行 create 场景校验并规范化输出（username 统一转小写、status 默认启用、dept_id 可选可空、role_ids 默认空数组）。
     *
     * @param array<string, mixed> $input
     * @return array{
     *     username: string,
     *     password: string,
     *     nickname: string,
     *     dept_id: int|null,
     *     role_ids: list<int>,
     *     email: string|null,
     *     phone: string|null,
     *     remark: string,
     *     status: int
     * }
     */
    public static function validateCreate(array $input): array
    {
        $prepared = self::prepareInput($input, true);
        [$validated, $roleIds] = self::runSceneWithStrictNullGuard($prepared, 'create');

        return [
            'username' => strtolower((string) $validated['username']),
            'password' => (string) $validated['password'],
            'nickname' => (string) $validated['nickname'],
            'dept_id' => isset($validated['dept_id']) ? (int) $validated['dept_id'] : null,
            'role_ids' => $roleIds,
            'email' => isset($validated['email']) ? (string) $validated['email'] : null,
            'phone' => isset($validated['phone']) ? (string) $validated['phone'] : null,
            'remark' => isset($validated['remark']) ? (string) $validated['remark'] : '',
            'status' => (int) $validated['status'],
        ];
    }

    /**
     * 执行 update 场景校验并保留显式传键标记（区分“未传该字段”与“显式传 null/[] 清空”）。
     *
     * @param array<string, mixed> $input
     * @return array{
     *     nickname: string,
     *     status: int,
     *     has_dept_id: bool,
     *     dept_id: int|null,
     *     has_role_ids: bool,
     *     role_ids: list<int>,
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
        $prepared = self::prepareInput($input, false);
        [$validated, $roleIds] = self::runSceneWithStrictNullGuard($prepared, 'update');

        return [
            'nickname' => (string) $validated['nickname'],
            'status' => (int) $validated['status'],
            'has_dept_id' => array_key_exists('dept_id', $input),
            'dept_id' => isset($validated['dept_id']) ? (int) $validated['dept_id'] : null,
            'has_role_ids' => array_key_exists('role_ids', $input),
            'role_ids' => $roleIds,
            'has_email' => array_key_exists('email', $input),
            'email' => isset($validated['email']) ? (string) $validated['email'] : null,
            'has_phone' => array_key_exists('phone', $input),
            'phone' => isset($validated['phone']) ? (string) $validated['phone'] : null,
            'has_remark' => array_key_exists('remark', $input),
            'remark' => isset($validated['remark']) ? (string) $validated['remark'] : '',
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    private static function prepareInput(array $input, bool $defaultStatus): array
    {
        $prepared = $input;

        foreach (['username', 'nickname', 'email', 'phone', 'remark'] as $field) {
            if (isset($prepared[$field]) && is_string($prepared[$field])) {
                $prepared[$field] = trim($prepared[$field]);
            }
        }

        if ($defaultStatus && (!array_key_exists('status', $prepared) || $prepared['status'] === null)) {
            $prepared['status'] = UserStatus::ENABLED->value;
        }

        return $prepared;
    }

    /**
     * 结合 webman/validation 场景校验与显式空串/布尔/正整数/role_ids 数组守卫，一次聚合返回全部字段级 422 明细。
     *
     * @param array<string, mixed> $prepared
     * @return array{0: array<string, mixed>, 1: list<int>}
     */
    private static function runSceneWithStrictNullGuard(array $prepared, string $scene): array
    {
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

        if (array_key_exists('dept_id', $prepared) && $prepared['dept_id'] !== null) {
            $rawDeptId = $prepared['dept_id'];
            if (is_bool($rawDeptId) || $rawDeptId === '' || (!is_int($rawDeptId) && (!is_string($rawDeptId) || preg_match('/^[1-9]\d*$/', trim($rawDeptId)) !== 1))) {
                $extraErrors['dept_id'][] = Translator::trans('custom_rules.dept_id_positive_or_null', [], 'system_validation');
            }
        }

        $roleIds = array_key_exists('role_ids', $prepared)
            ? RoleValidator::parsePositiveIdArray($prepared['role_ids'], 'role_ids', $extraErrors)
            : [];

        if (array_key_exists('status', $prepared) && is_bool($prepared['status'])) {
            $extraErrors['status'][] = Translator::trans('custom_rules.status_zero_or_one', [], 'system_validation');
        }

        try {
            $validated = self::make($prepared)->withScene($scene)->validate();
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

        return [$validated, $roleIds];
    }
}
