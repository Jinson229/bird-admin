<?php

declare(strict_types=1);

namespace app\module\system\validator;

use app\common\exception\ValidationException;
use app\common\validation\BaseValidator;
use app\common\validation\PaginationValidator;
use app\module\system\table\UserTable;

/**
 * 管理员分页列表查询参数校验器，校验分页边界（1..100）、关键词/状态/部门子树筛选及白名单排序字段。
 */
final class UserListValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [];

    /**
     * @param array<string, mixed> $input
     * @return array{
     *     page: int,
     *     page_size: int,
     *     username: string|null,
     *     nickname: string|null,
     *     status: int|null,
     *     dept_id: int|null,
     *     include_children: bool,
     *     role_id: int|null,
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

        $username = null;
        if (array_key_exists('username', $input) && $input['username'] !== null && $input['username'] !== '') {
            if (!is_string($input['username'])) {
                $errors['username'][] = 'The username filter must be a string.';
            } else {
                $trimmed = trim($input['username']);
                if (mb_strlen($trimmed) > 64) {
                    $errors['username'][] = 'The username filter may not exceed 64 characters.';
                } elseif ($trimmed !== '') {
                    $username = strtolower($trimmed);
                }
            }
        }

        $nickname = null;
        if (array_key_exists('nickname', $input) && $input['nickname'] !== null && $input['nickname'] !== '') {
            if (!is_string($input['nickname'])) {
                $errors['nickname'][] = 'The nickname filter must be a string.';
            } else {
                $trimmed = trim($input['nickname']);
                if (mb_strlen($trimmed) > 64) {
                    $errors['nickname'][] = 'The nickname filter may not exceed 64 characters.';
                } elseif ($trimmed !== '') {
                    $nickname = $trimmed;
                }
            }
        }

        $status = null;
        if (array_key_exists('status', $input) && $input['status'] !== null && $input['status'] !== '') {
            $parsedStatus = PaginationValidator::parseStrictInt($input['status']);
            if ($parsedStatus === null || ($parsedStatus !== 0 && $parsedStatus !== 1)) {
                $errors['status'][] = 'The status filter must be 0 or 1.';
            } else {
                $status = $parsedStatus;
            }
        }

        $deptId = null;
        if (array_key_exists('dept_id', $input) && $input['dept_id'] !== null && $input['dept_id'] !== '') {
            $parsedDeptId = PaginationValidator::parseStrictInt($input['dept_id']);
            if ($parsedDeptId === null || $parsedDeptId < 1) {
                $errors['dept_id'][] = 'The dept_id filter must be a positive integer.';
            } else {
                $deptId = $parsedDeptId;
            }
        }

        $includeChildren = true;
        if (array_key_exists('include_children', $input) && $input['include_children'] !== null && $input['include_children'] !== '') {
            $rawInclude = $input['include_children'];
            if (is_bool($rawInclude)) {
                $includeChildren = $rawInclude;
            } else {
                $parsedInclude = PaginationValidator::parseStrictInt($rawInclude);
                if ($parsedInclude === null || ($parsedInclude !== 0 && $parsedInclude !== 1)) {
                    $errors['include_children'][] = 'The include_children filter must be 0 or 1.';
                } else {
                    $includeChildren = $parsedInclude === 1;
                }
            }
        }

        $roleId = null;
        if (array_key_exists('role_id', $input) && $input['role_id'] !== null && $input['role_id'] !== '') {
            $parsedRoleId = PaginationValidator::parseStrictInt($input['role_id']);
            if ($parsedRoleId === null || $parsedRoleId < 1) {
                $errors['role_id'][] = 'The role_id filter must be a positive integer.';
            } else {
                $roleId = $parsedRoleId;
            }
        }

        $sortBy = null;
        if (array_key_exists('sort_by', $input) && $input['sort_by'] !== null && $input['sort_by'] !== '') {
            if (!is_string($input['sort_by'])) {
                $errors['sort_by'][] = 'The sort_by field must be a string.';
            } else {
                $candidate = trim($input['sort_by']);
                if (!in_array($candidate, UserTable::SORTABLE_COLUMNS, true)) {
                    $errors['sort_by'][] = 'The selected sort_by field is not sortable.';
                } else {
                    $sortBy = $candidate;
                }
            }
        }

        $sortDir = 'desc';
        if (array_key_exists('sort_dir', $input) && $input['sort_dir'] !== null && $input['sort_dir'] !== '') {
            if (!is_string($input['sort_dir'])) {
                $errors['sort_dir'][] = 'The sort_dir field must be asc or desc.';
            } else {
                $normalizedDir = strtolower(trim($input['sort_dir']));
                if ($normalizedDir !== 'asc' && $normalizedDir !== 'desc') {
                    $errors['sort_dir'][] = 'The sort_dir field must be asc or desc.';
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
            'username' => $username,
            'nickname' => $nickname,
            'status' => $status,
            'dept_id' => $deptId,
            'include_children' => $includeChildren,
            'role_id' => $roleId,
            'sort_by' => $sortBy,
            'sort_dir' => $sortDir,
        ];
    }
}
