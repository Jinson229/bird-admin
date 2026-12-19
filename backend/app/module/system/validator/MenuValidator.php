<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\module\ModuleRegistry;
use app\common\validation\BaseValidator;
use app\module\system\enum\MenuType;
use app\module\system\enum\UserStatus;

/**
 * 菜单列表筛选、创建与编辑统一校验器：
 * - 强制完整字段边界（code/title/type/icon/route_path/permission_code/sort/visible/status）；
 * - 校验白名单图标、严格类型字段约束（目录禁绑路径与权限码、菜单必填相对路径、按钮必填权限码且禁填图标路径）；
 * - 校验非空 permission_code 必须已在 ModuleRegistry 注册，编辑禁止变更已有 code。
 */
final class MenuValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'code' => ['required', 'string', 'regex:/^[a-z0-9._-]{2,64}$/'],
        'parent_id' => ['nullable', 'integer', 'min:1'],
        'type' => ['required', 'integer', 'in:1,2,3'],
        'title' => ['required', 'string', 'min:1', 'max:64'],
        'icon' => ['nullable', 'string', 'max:64'],
        'route_path' => ['nullable', 'string', 'max:128'],
        'permission_code' => ['nullable', 'string', 'max:128'],
        'sort' => ['nullable', 'integer', 'min:0', 'max:99999'],
        'status' => ['required', 'integer', 'in:0,1'],
    ];

    /** @var array<string, list<string>> */
    protected array $scenes = [
        'create' => ['code', 'parent_id', 'type', 'title', 'icon', 'route_path', 'permission_code', 'sort', 'status'],
        'update' => ['parent_id', 'type', 'title', 'icon', 'route_path', 'permission_code', 'sort', 'status'],
    ];

    /**
     * 校验非分页菜单树筛选条件（title / status / type）。
     *
     * @param array<string, mixed> $query
     * @return array{title: string|null, status: int|null, type: int|null}
     */
    public static function validateList(array $query): array
    {
        /** @var array<string, list<string>> $errors */
        $errors = [];

        $title = null;
        if (array_key_exists('title', $query) && $query['title'] !== null && $query['title'] !== '') {
            if (!is_string($query['title'])) {
                $errors['title'][] = Translator::trans('custom_rules.filter_string', ['field' => Translator::trans('attributes.title', [], 'system_validation')], 'system_validation');
            } else {
                $trimmed = trim($query['title']);
                if (mb_strlen($trimmed) > 64) {
                    $errors['title'][] = Translator::trans('custom_rules.filter_max_64', ['field' => Translator::trans('attributes.title', [], 'system_validation')], 'system_validation');
                } elseif ($trimmed !== '') {
                    $title = $trimmed;
                }
            }
        }

        $status = null;
        if (array_key_exists('status', $query) && $query['status'] !== null && $query['status'] !== '') {
            $raw = $query['status'];
            if (is_bool($raw) || (!is_int($raw) && (!is_string($raw) || preg_match('/^[01]$/', trim($raw)) !== 1))) {
                $errors['status'][] = Translator::trans('custom_rules.filter_status_binary', [], 'system_validation');
            } else {
                $parsed = is_int($raw) ? $raw : (int) trim($raw);
                if ($parsed !== 0 && $parsed !== 1) {
                    $errors['status'][] = Translator::trans('custom_rules.filter_status_binary', [], 'system_validation');
                } else {
                    $status = $parsed;
                }
            }
        }

        $type = null;
        if (array_key_exists('type', $query) && $query['type'] !== null && $query['type'] !== '') {
            $raw = $query['type'];
            if (is_bool($raw) || (!is_int($raw) && (!is_string($raw) || preg_match('/^[123]$/', trim($raw)) !== 1))) {
                $errors['type'][] = Translator::trans('custom_rules.filter_menu_type_enum', [], 'system_validation');
            } else {
                $parsed = is_int($raw) ? $raw : (int) trim($raw);
                if ($parsed < 1 || $parsed > 3) {
                    $errors['type'][] = Translator::trans('custom_rules.filter_menu_type_enum', [], 'system_validation');
                } else {
                    $type = $parsed;
                }
            }
        }

        if ($errors !== []) {
            $first = reset($errors);

            throw new ValidationException($first[0], $errors);
        }

        return [
            'title' => $title,
            'status' => $status,
            'type' => $type,
        ];
    }

    /**
     * 校验后台一键同步菜单请求体（仅接受可选严格布尔字段 reset，默认 false）。
     *
     * @param array<string, mixed> $input
     * @return array{reset: bool}
     */
    public static function validateSync(array $input): array
    {
        if (!array_key_exists('reset', $input) || $input['reset'] === null) {
            return ['reset' => false];
        }

        if (!is_bool($input['reset'])) {
            $message = Translator::trans('custom_rules.reset_boolean', [], 'system_validation');

            throw new ValidationException($message, [
                'reset' => [$message],
            ]);
        }

        return ['reset' => $input['reset']];
    }

    /**
     * 校验创建菜单请求并规范化输出（按钮 visible 固定归一化为 false）。
     *
     * @param array<string, mixed> $input
     * @return array{
     *     code: string,
     *     parent_id: int|null,
     *     type: int,
     *     title: string,
     *     icon: string|null,
     *     route_path: string|null,
     *     permission_code: string|null,
     *     sort: int,
     *     visible: bool,
     *     status: int
     * }
     */
    public static function validateCreate(array $input, ?ModuleRegistry $registry = null): array
    {
        $prepared = self::prepareInput($input, true);
        $result = self::runSceneWithMenuGuards($prepared, 'create', null, $registry);

        return [
            'code' => (string) $result['code'],
            'parent_id' => $result['parent_id'],
            'type' => $result['type'],
            'title' => $result['title'],
            'icon' => $result['icon'],
            'route_path' => $result['route_path'],
            'permission_code' => $result['permission_code'],
            'sort' => $result['sort'],
            'visible' => $result['visible'],
            'status' => $result['status'],
        ];
    }

    /**
     * 校验编辑菜单请求：若显式提交 code 且与原 code 不同直接返回 422（保护稳定同步键不可变）。
     *
     * @param array<string, mixed> $input
     * @return array{
     *     parent_id: int|null,
     *     type: int,
     *     title: string,
     *     icon: string|null,
     *     route_path: string|null,
     *     permission_code: string|null,
     *     sort: int,
     *     visible: bool,
     *     status: int
     * }
     */
    public static function validateUpdate(array $input, string $existingCode, ?ModuleRegistry $registry = null): array
    {
        $prepared = self::prepareInput($input, true);
        $result = self::runSceneWithMenuGuards($prepared, 'update', $existingCode, $registry);

        return [
            'parent_id' => $result['parent_id'],
            'type' => $result['type'],
            'title' => $result['title'],
            'icon' => $result['icon'],
            'route_path' => $result['route_path'],
            'permission_code' => $result['permission_code'],
            'sort' => $result['sort'],
            'visible' => $result['visible'],
            'status' => $result['status'],
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    private static function prepareInput(array $input, bool $applyDefaults): array
    {
        $prepared = $input;

        foreach (['code', 'title', 'icon', 'route_path', 'permission_code'] as $field) {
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
            if (!array_key_exists('visible', $prepared) || $prepared['visible'] === null) {
                $prepared['visible'] = true;
            }
        }

        return $prepared;
    }

    /**
     * @param array<string, mixed> $prepared
     * @return array{
     *     code: string|null,
     *     parent_id: int|null,
     *     type: int,
     *     title: string,
     *     icon: string|null,
     *     route_path: string|null,
     *     permission_code: string|null,
     *     sort: int,
     *     visible: bool,
     *     status: int
     * }
     */
    private static function runSceneWithMenuGuards(
        array $prepared,
        string $scene,
        ?string $existingCode,
        ?ModuleRegistry $registry,
    ): array {
        /** @var array<string, list<string>> $extraErrors */
        $extraErrors = [];

        if ($scene === 'update' && array_key_exists('code', $prepared)) {
            if (!is_string($prepared['code']) || $prepared['code'] !== $existingCode) {
                $extraErrors['code'][] = Translator::trans('custom_rules.menu_code_immutable', [], 'system_validation');
            }
        }

        foreach (['icon', 'route_path', 'permission_code'] as $nullableStringField) {
            if (array_key_exists($nullableStringField, $prepared) && $prepared[$nullableStringField] === '') {
                $fieldLabel = Translator::trans('attributes.' . $nullableStringField, [], 'system_validation');
                $extraErrors[$nullableStringField][] = Translator::trans(
                    'custom_rules.nullable_field_no_empty_string',
                    ['field' => $fieldLabel],
                    'system_validation'
                );
            }
        }

        if (array_key_exists('parent_id', $prepared) && $prepared['parent_id'] !== null) {
            $rawParent = $prepared['parent_id'];
            if (is_bool($rawParent) || $rawParent === '' || (!is_int($rawParent) && (!is_string($rawParent) || preg_match('/^[1-9]\d*$/', trim($rawParent)) !== 1))) {
                $extraErrors['parent_id'][] = Translator::trans('custom_rules.parent_id_positive_or_null', [], 'system_validation');
            }
        }

        if (array_key_exists('type', $prepared) && is_bool($prepared['type'])) {
            $extraErrors['type'][] = Translator::trans('custom_rules.type_enum', [], 'system_validation');
        }
        if (array_key_exists('sort', $prepared) && is_bool($prepared['sort'])) {
            $extraErrors['sort'][] = Translator::trans('custom_rules.sort_range', [], 'system_validation');
        }
        if (array_key_exists('status', $prepared) && is_bool($prepared['status'])) {
            $extraErrors['status'][] = Translator::trans('custom_rules.status_zero_or_one', [], 'system_validation');
        }

        $visible = true;
        $rawVisible = $prepared['visible'] ?? true;
        if (is_bool($rawVisible)) {
            $visible = $rawVisible;
        } elseif ($rawVisible === 0 || $rawVisible === 1 || $rawVisible === '0' || $rawVisible === '1') {
            $visible = (int) $rawVisible === 1;
        } else {
            $extraErrors['visible'][] = Translator::trans('custom_rules.visible_boolean', [], 'system_validation');
        }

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

        $type = (int) $validated['type'];
        $icon = isset($validated['icon']) ? (string) $validated['icon'] : null;
        $routePath = isset($validated['route_path']) ? (string) $validated['route_path'] : null;
        $permissionCode = isset($validated['permission_code']) ? (string) $validated['permission_code'] : null;
        $parentId = isset($validated['parent_id']) ? (int) $validated['parent_id'] : null;

        if ($icon !== null) {
            if ($type === MenuType::BUTTON->value) {
                $extraErrors['icon'][] = Translator::trans('custom_rules.button_no_icon', [], 'system_validation');
            } elseif (!ModuleRegistry::isAllowedMenuIcon($icon)) {
                $extraErrors['icon'][] = Translator::trans('custom_rules.icon_not_allowed', [], 'system_validation');
            }
        }

        if ($type === MenuType::DIRECTORY->value) {
            if ($routePath !== null) {
                $extraErrors['route_path'][] = Translator::trans('custom_rules.directory_null_route', [], 'system_validation');
            }
            if ($permissionCode !== null) {
                $extraErrors['permission_code'][] = Translator::trans('custom_rules.directory_null_permission', [], 'system_validation');
            }
        } elseif ($type === MenuType::MENU->value) {
            if ($routePath === null || !ModuleRegistry::isValidRelativeRoutePath($routePath)) {
                $extraErrors['route_path'][] = Translator::trans('custom_rules.page_route_required', [], 'system_validation');
            }
        } elseif ($type === MenuType::BUTTON->value) {
            if ($routePath !== null) {
                $extraErrors['route_path'][] = Translator::trans('custom_rules.button_null_route', [], 'system_validation');
            }
            if ($parentId === null) {
                $extraErrors['parent_id'][] = Translator::trans('custom_rules.button_parent_required', [], 'system_validation');
            }
            if ($permissionCode === null) {
                $extraErrors['permission_code'][] = Translator::trans('custom_rules.button_permission_required', [], 'system_validation');
            }
        }

        if ($permissionCode !== null) {
            if (!ModuleRegistry::isValidPermissionFormat($permissionCode)) {
                $extraErrors['permission_code'][] = Translator::trans('custom_rules.permission_format_invalid', [], 'system_validation');
            } else {
                $activeRegistry = $registry ?? ModuleRegistry::instance();
                if (!$activeRegistry->hasPermissionCode($permissionCode)) {
                    $extraErrors['permission_code'][] = Translator::trans(
                        'custom_rules.permission_not_registered',
                        ['permission' => $permissionCode],
                        'system_validation'
                    );
                }
            }
        }

        if ($extraErrors !== []) {
            $firstGroup = reset($extraErrors);

            throw new ValidationException($firstGroup[0], $extraErrors);
        }

        return [
            'code' => isset($validated['code']) ? (string) $validated['code'] : null,
            'parent_id' => $parentId,
            'type' => $type,
            'title' => (string) $validated['title'],
            'icon' => $icon,
            'route_path' => $routePath,
            'permission_code' => $permissionCode,
            'sort' => isset($validated['sort']) ? (int) $validated['sort'] : 0,
            'visible' => $type === MenuType::BUTTON->value ? false : $visible,
            'status' => (int) $validated['status'],
        ];
    }
}
