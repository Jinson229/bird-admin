<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\BaseValidator;
use app\module\system\enum\UserStatus;

/**
 * 部门列表筛选、创建与编辑统一校验器：复用 webman/validation $rules 与 $scenes，
 * 并显式守卫 parent_id / status 的布尔误传与空串边界。
 */
final class DeptValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'name' => ['required', 'string', 'min:1', 'max:64'],
        'parent_id' => ['nullable', 'integer', 'min:1'],
        'sort' => ['nullable', 'integer', 'min:0', 'max:99999'],
        'status' => ['required', 'integer', 'in:0,1'],
        'remark' => ['nullable', 'string', 'max:255'],
    ];

    /** @var array<string, list<string>> */
    protected array $scenes = [
        'create' => ['name', 'parent_id', 'sort', 'status', 'remark'],
        'update' => ['name', 'parent_id', 'sort', 'status', 'remark'],
    ];

    /**
     * 校验非分页部门树查询筛选条件（name / status）。
     *
     * @param array<string, mixed> $query
     * @return array{name: string|null, status: int|null}
     */
    public static function validateList(array $query): array
    {
        /** @var array<string, list<string>> $errors */
        $errors = [];

        $name = null;
        if (array_key_exists('name', $query) && $query['name'] !== null && $query['name'] !== '') {
            if (!is_string($query['name'])) {
                $errors['name'][] = Translator::trans('custom_rules.filter_string', ['field' => Translator::trans('attributes.name', [], 'system_validation')], 'system_validation');
            } else {
                $trimmed = trim($query['name']);
                if (mb_strlen($trimmed) > 64) {
                    $errors['name'][] = Translator::trans('custom_rules.filter_max_64', ['field' => Translator::trans('attributes.name', [], 'system_validation')], 'system_validation');
                } elseif ($trimmed !== '') {
                    $name = $trimmed;
                }
            }
        }

        $status = null;
        if (array_key_exists('status', $query) && $query['status'] !== null && $query['status'] !== '') {
            $rawStatus = $query['status'];
            if (is_bool($rawStatus) || (!is_int($rawStatus) && (!is_string($rawStatus) || preg_match('/^[01]$/', trim($rawStatus)) !== 1))) {
                $errors['status'][] = Translator::trans('custom_rules.filter_status_binary', [], 'system_validation');
            } else {
                $parsed = is_int($rawStatus) ? $rawStatus : (int) trim($rawStatus);
                if ($parsed !== 0 && $parsed !== 1) {
                    $errors['status'][] = Translator::trans('custom_rules.filter_status_binary', [], 'system_validation');
                } else {
                    $status = $parsed;
                }
            }
        }

        if ($errors !== []) {
            $first = reset($errors);

            throw new ValidationException($first[0], $errors);
        }

        return [
            'name' => $name,
            'status' => $status,
        ];
    }

    /**
     * 校验创建部门参数（sort 默认 0，status 默认启用 1，remark 默认 ""）。
     *
     * @param array<string, mixed> $input
     * @return array{
     *     name: string,
     *     parent_id: int|null,
     *     sort: int,
     *     status: int,
     *     remark: string
     * }
     */
    public static function validateCreate(array $input): array
    {
        $prepared = self::prepareInput($input, true);
        $validated = self::runSceneWithStrictGuards($prepared, 'create');

        return [
            'name' => (string) $validated['name'],
            'parent_id' => isset($validated['parent_id']) ? (int) $validated['parent_id'] : null,
            'sort' => isset($validated['sort']) ? (int) $validated['sort'] : 0,
            'status' => (int) $validated['status'],
            'remark' => isset($validated['remark']) ? (string) $validated['remark'] : '',
        ];
    }

    /**
     * 校验编辑部门参数，显式记录是否传入 parent_id / sort / remark 以支持部分字段保持原值或清空。
     *
     * @param array<string, mixed> $input
     * @return array{
     *     name: string,
     *     has_parent_id: bool,
     *     parent_id: int|null,
     *     has_sort: bool,
     *     sort: int,
     *     status: int,
     *     has_remark: bool,
     *     remark: string
     * }
     */
    public static function validateUpdate(array $input): array
    {
        $prepared = self::prepareInput($input, false);
        $validated = self::runSceneWithStrictGuards($prepared, 'update');

        return [
            'name' => (string) $validated['name'],
            'has_parent_id' => array_key_exists('parent_id', $input),
            'parent_id' => isset($validated['parent_id']) ? (int) $validated['parent_id'] : null,
            'has_sort' => array_key_exists('sort', $input),
            'sort' => isset($validated['sort']) ? (int) $validated['sort'] : 0,
            'status' => (int) $validated['status'],
            'has_remark' => array_key_exists('remark', $input),
            'remark' => isset($validated['remark']) ? (string) $validated['remark'] : '',
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    private static function prepareInput(array $input, bool $applyDefaults): array
    {
        $prepared = $input;

        foreach (['name', 'remark'] as $field) {
            if (isset($prepared[$field]) && is_string($prepared[$field])) {
                $prepared[$field] = trim($prepared[$field]);
            }
        }

        if ($applyDefaults) {
            if (!array_key_exists('status', $prepared) || $prepared['status'] === null) {
                $prepared['status'] = UserStatus::ENABLED->value;
            }
            if (!array_key_exists('sort', $prepared) || $prepared['sort'] === null) {
                $prepared['sort'] = 0;
            }
        }

        return $prepared;
    }

    /**
     * @param array<string, mixed> $prepared
     * @return array<string, mixed>
     */
    private static function runSceneWithStrictGuards(array $prepared, string $scene): array
    {
        /** @var array<string, list<string>> $extraErrors */
        $extraErrors = [];

        if (array_key_exists('parent_id', $prepared) && $prepared['parent_id'] !== null) {
            $rawParent = $prepared['parent_id'];
            if (is_bool($rawParent) || $rawParent === '' || (!is_int($rawParent) && (!is_string($rawParent) || preg_match('/^[1-9]\d*$/', trim($rawParent)) !== 1))) {
                $extraErrors['parent_id'][] = Translator::trans('custom_rules.parent_id_positive_or_null', [], 'system_validation');
            }
        }

        if (array_key_exists('sort', $prepared) && $prepared['sort'] !== null && is_bool($prepared['sort'])) {
            $extraErrors['sort'][] = Translator::trans('custom_rules.sort_range', [], 'system_validation');
        }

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

        return $validated;
    }
}
