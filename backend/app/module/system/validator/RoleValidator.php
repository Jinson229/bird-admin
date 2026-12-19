<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\BaseValidator;
use app\module\system\enum\DataScopeType;
use app\module\system\enum\UserStatus;

/**
 * 角色创建与编辑统一校验器：
 * - 强制 code 创建必填（小写 2..64 位）且编辑不可修改；
 * - 校验 5 档 data_scope（1..5，默认 4=SELF；当为 5=CUSTOM 时要求至少 1 个合法正整数 dept_id）；
 * - 严格解析 menu_ids 与 dept_ids（兼容 64 位十进制字符串 ID 并自动去重排序，拒绝布尔/空串/非正整数）。
 */
final class RoleValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'code' => ['required', 'string', 'regex:/^[A-Za-z0-9_-]{2,64}$/'],
        'name' => ['required', 'string', 'min:1', 'max:64'],
        'data_scope' => ['required', 'integer', 'in:1,2,3,4,5'],
        'sort' => ['nullable', 'integer', 'min:0', 'max:99999'],
        'status' => ['required', 'integer', 'in:0,1'],
        'remark' => ['nullable', 'string', 'max:255'],
    ];

    /** @var array<string, list<string>> */
    protected array $scenes = [
        'create' => ['code', 'name', 'data_scope', 'sort', 'status', 'remark'],
        'update' => ['name', 'data_scope', 'sort', 'status', 'remark'],
    ];

    /**
     * @param array<string, mixed> $input
     * @return array{
     *     code: string,
     *     name: string,
     *     data_scope: int,
     *     sort: int,
     *     status: int,
     *     remark: string,
     *     menu_ids: list<int>,
     *     dept_ids: list<int>
     * }
     */
    public static function validateCreate(array $input): array
    {
        $prepared = self::prepareInput($input, true);
        $result = self::runSceneWithRoleGuards($prepared, 'create', null);

        return [
            'code' => strtolower((string) $result['code']),
            'name' => $result['name'],
            'data_scope' => $result['data_scope'],
            'sort' => $result['sort'],
            'status' => $result['status'],
            'remark' => $result['remark'],
            'menu_ids' => $result['menu_ids'],
            'dept_ids' => $result['dept_ids'],
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @return array{
     *     name: string,
     *     data_scope: int,
     *     sort: int,
     *     status: int,
     *     remark: string,
     *     has_menu_ids: bool,
     *     menu_ids: list<int>,
     *     has_dept_ids: bool,
     *     dept_ids: list<int>
     * }
     */
    public static function validateUpdate(array $input, string $existingCode): array
    {
        $prepared = self::prepareInput($input, false);
        $result = self::runSceneWithRoleGuards($prepared, 'update', $existingCode);

        return [
            'name' => $result['name'],
            'data_scope' => $result['data_scope'],
            'sort' => $result['sort'],
            'status' => $result['status'],
            'remark' => $result['remark'],
            'has_menu_ids' => array_key_exists('menu_ids', $input),
            'menu_ids' => $result['menu_ids'],
            'has_dept_ids' => array_key_exists('dept_ids', $input),
            'dept_ids' => $result['dept_ids'],
        ];
    }

    /**
     * 解析并校验正整数 ID 数组（兼容 PHP 整型与 64 位十进制字符串 ID，去重升序）。
     *
     * @param array<string, list<string>> $errors
     * @return list<int>
     */
    public static function parsePositiveIdArray(mixed $raw, string $field, array &$errors): array
    {
        if ($raw === null) {
            return [];
        }
        $fieldLabel = Translator::trans('attributes.' . $field, [], 'system_validation');
        if (!is_array($raw)) {
            $errors[$field][] = Translator::trans('custom_rules.id_array_required', ['field' => $fieldLabel], 'system_validation');

            return [];
        }

        $unique = [];
        foreach ($raw as $item) {
            if (is_bool($item)) {
                $errors[$field][] = Translator::trans('custom_rules.id_array_positive_only', ['field' => $fieldLabel], 'system_validation');

                return [];
            }
            if (is_int($item)) {
                if ($item < 1) {
                    $errors[$field][] = Translator::trans('custom_rules.id_array_positive_only', ['field' => $fieldLabel], 'system_validation');

                    return [];
                }
                $unique[$item] = $item;
                continue;
            }
            if (is_string($item) && preg_match('/^[1-9]\d*$/', trim($item)) === 1) {
                $trimmed = trim($item);
                $parsed = filter_var($trimmed, FILTER_VALIDATE_INT);
                if (!is_int($parsed) || $parsed < 1) {
                    $errors[$field][] = Translator::trans('custom_rules.id_array_out_of_range', ['field' => $fieldLabel], 'system_validation');

                    return [];
                }
                $unique[$parsed] = $parsed;
                continue;
            }

            $errors[$field][] = Translator::trans('custom_rules.id_array_positive_only', ['field' => $fieldLabel], 'system_validation');

            return [];
        }

        $list = array_values($unique);
        sort($list);

        return $list;
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    private static function prepareInput(array $input, bool $applyDefaults): array
    {
        $prepared = $input;

        foreach (['code', 'name', 'remark'] as $field) {
            if (isset($prepared[$field]) && is_string($prepared[$field])) {
                $prepared[$field] = trim($prepared[$field]);
            }
        }

        if ($applyDefaults) {
            if (!array_key_exists('data_scope', $prepared) || $prepared['data_scope'] === null) {
                $prepared['data_scope'] = DataScopeType::SELF->value;
            }
            if (!array_key_exists('status', $prepared) || $prepared['status'] === null) {
                $prepared['status'] = UserStatus::ENABLED->value;
            }
            if (!array_key_exists('sort', $prepared) || $prepared['sort'] === null) {
                $prepared['sort'] = 0;
            }
        } elseif (!array_key_exists('sort', $prepared) || $prepared['sort'] === null) {
            $prepared['sort'] = 0;
        }

        return $prepared;
    }

    /**
     * @param array<string, mixed> $prepared
     * @return array{
     *     code: string|null,
     *     name: string,
     *     data_scope: int,
     *     sort: int,
     *     status: int,
     *     remark: string,
     *     menu_ids: list<int>,
     *     dept_ids: list<int>
     * }
     */
    private static function runSceneWithRoleGuards(array $prepared, string $scene, ?string $existingCode): array
    {
        /** @var array<string, list<string>> $extraErrors */
        $extraErrors = [];

        if ($scene === 'update' && array_key_exists('code', $prepared)) {
            if (!is_string($prepared['code']) || strtolower($prepared['code']) !== strtolower((string) $existingCode)) {
                $extraErrors['code'][] = Translator::trans('custom_rules.role_code_immutable', [], 'system_validation');
            }
        }

        foreach (['data_scope', 'sort', 'status'] as $intField) {
            if (array_key_exists($intField, $prepared) && is_bool($prepared[$intField])) {
                $fieldLabel = Translator::trans('attributes.' . $intField, [], 'system_validation');
                $extraErrors[$intField][] = Translator::trans('custom_rules.valid_integer', ['field' => $fieldLabel], 'system_validation');
            }
        }

        $menuIds = array_key_exists('menu_ids', $prepared)
            ? self::parsePositiveIdArray($prepared['menu_ids'], 'menu_ids', $extraErrors)
            : [];
        $deptIds = array_key_exists('dept_ids', $prepared)
            ? self::parsePositiveIdArray($prepared['dept_ids'], 'dept_ids', $extraErrors)
            : [];

        $validated = [];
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

        $dataScope = (int) $validated['data_scope'];
        if ($dataScope === DataScopeType::CUSTOM->value) {
            if ($scene === 'create' && $deptIds === []) {
                $extraErrors['dept_ids'][] = Translator::trans('custom_rules.custom_scope_requires_depts', [], 'system_validation');
            } elseif ($scene === 'update' && array_key_exists('dept_ids', $prepared) && $deptIds === []) {
                $extraErrors['dept_ids'][] = Translator::trans('custom_rules.custom_scope_requires_depts', [], 'system_validation');
            }
        }

        if ($extraErrors !== []) {
            $firstGroup = reset($extraErrors);

            throw new ValidationException($firstGroup[0], $extraErrors);
        }

        return [
            'code' => isset($validated['code']) ? (string) $validated['code'] : null,
            'name' => (string) $validated['name'],
            'data_scope' => $dataScope,
            'sort' => isset($validated['sort']) ? (int) $validated['sort'] : 0,
            'status' => (int) $validated['status'],
            'remark' => isset($validated['remark']) ? (string) $validated['remark'] : '',
            'menu_ids' => $menuIds,
            'dept_ids' => $dataScope === DataScopeType::CUSTOM->value ? $deptIds : [],
        ];
    }
}
