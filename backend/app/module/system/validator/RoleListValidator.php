<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\BaseValidator;
use app\common\validation\PaginationValidator;
use app\module\system\table\RoleTable;

/**
 * 角色标准分页列表查询校验器：校验分页边界（1..100）、code/name/status/data_scope 筛选与白名单排序。
 */
final class RoleListValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [];

    /**
     * @param array<string, mixed> $input
     * @return array{
     *     page: int,
     *     page_size: int,
     *     code: string|null,
     *     name: string|null,
     *     status: int|null,
     *     data_scope: int|null,
     *     sort_by: string|null,
     *     sort_dir: 'asc'|'desc'
     * }
     */
    public static function validateInput(array $input): array
    {
        $errors = [];
        $page = PaginationValidator::DEFAULT_PAGE;
        $pageSize = PaginationValidator::DEFAULT_PAGE_SIZE;

        try {
            $pagination = PaginationValidator::resolve($input);
            $page = $pagination['page'];
            $pageSize = $pagination['page_size'];
        } catch (ValidationException $e) {
            foreach ($e->errors() ?? [] as $field => $messages) {
                $errors[$field] = $messages;
            }
        }

        $code = null;
        if (array_key_exists('code', $input) && $input['code'] !== null && $input['code'] !== '') {
            if (!is_string($input['code'])) {
                $errors['code'][] = Translator::trans('custom_rules.filter_string', ['field' => Translator::trans('attributes.code', [], 'system_validation')], 'system_validation');
            } else {
                $trimmed = strtolower(trim($input['code']));
                if (mb_strlen($trimmed) > 64) {
                    $errors['code'][] = Translator::trans('custom_rules.filter_max_64', ['field' => Translator::trans('attributes.code', [], 'system_validation')], 'system_validation');
                } elseif ($trimmed !== '') {
                    $code = $trimmed;
                }
            }
        }

        $name = null;
        if (array_key_exists('name', $input) && $input['name'] !== null && $input['name'] !== '') {
            if (!is_string($input['name'])) {
                $errors['name'][] = Translator::trans('custom_rules.filter_string', ['field' => Translator::trans('attributes.name', [], 'system_validation')], 'system_validation');
            } else {
                $trimmed = trim($input['name']);
                if (mb_strlen($trimmed) > 64) {
                    $errors['name'][] = Translator::trans('custom_rules.filter_max_64', ['field' => Translator::trans('attributes.name', [], 'system_validation')], 'system_validation');
                } elseif ($trimmed !== '') {
                    $name = $trimmed;
                }
            }
        }

        $status = null;
        if (array_key_exists('status', $input) && $input['status'] !== null && $input['status'] !== '') {
            $parsedStatus = PaginationValidator::parseStrictInt($input['status']);
            if ($parsedStatus === null || ($parsedStatus !== 0 && $parsedStatus !== 1)) {
                $errors['status'][] = Translator::trans('custom_rules.filter_status_binary', [], 'system_validation');
            } else {
                $status = $parsedStatus;
            }
        }

        $dataScope = null;
        if (array_key_exists('data_scope', $input) && $input['data_scope'] !== null && $input['data_scope'] !== '') {
            $parsedScope = PaginationValidator::parseStrictInt($input['data_scope']);
            if ($parsedScope === null || $parsedScope < 1 || $parsedScope > 5) {
                $errors['data_scope'][] = Translator::trans('custom_rules.filter_data_scope_range', [], 'system_validation');
            } else {
                $dataScope = $parsedScope;
            }
        }

        $sortBy = null;
        if (array_key_exists('sort_by', $input) && $input['sort_by'] !== null && $input['sort_by'] !== '') {
            if (!is_string($input['sort_by'])) {
                $errors['sort_by'][] = Translator::trans('custom_rules.sort_by_string', [], 'system_validation');
            } else {
                $candidate = trim($input['sort_by']);
                if (!in_array($candidate, RoleTable::SORTABLE_COLUMNS, true)) {
                    $errors['sort_by'][] = Translator::trans('custom_rules.sort_by_not_sortable', [], 'system_validation');
                } else {
                    $sortBy = $candidate;
                }
            }
        }

        $sortDir = 'asc';
        if (array_key_exists('sort_dir', $input) && $input['sort_dir'] !== null && $input['sort_dir'] !== '') {
            if (!is_string($input['sort_dir'])) {
                $errors['sort_dir'][] = Translator::trans('custom_rules.sort_dir_enum', [], 'system_validation');
            } else {
                $normalizedDir = strtolower(trim($input['sort_dir']));
                if ($normalizedDir !== 'asc' && $normalizedDir !== 'desc') {
                    $errors['sort_dir'][] = Translator::trans('custom_rules.sort_dir_enum', [], 'system_validation');
                } else {
                    $sortDir = $normalizedDir;
                }
            }
        }

        if ($errors !== []) {
            $firstGroup = reset($errors);

            throw new ValidationException($firstGroup[0], $errors);
        }

        return [
            'page' => $page,
            'page_size' => $pageSize,
            'code' => $code,
            'name' => $name,
            'status' => $status,
            'data_scope' => $dataScope,
            'sort_by' => $sortBy,
            'sort_dir' => $sortDir,
        ];
    }
}
