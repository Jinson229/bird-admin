<?php

declare(strict_types=1);

namespace app\module\ops\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\PaginationValidator;
use app\module\ops\table\LoginLogTable;

/**
 * 登录日志分页列表查询参数校验器（分页 1..100 边界、动作/状态枚举、闭区间时间段与排序白名单）。
 *
 * @phpstan-type LoginLogListFilters array{
 *     page: int,
 *     page_size: int,
 *     username: ?string,
 *     client_ip: ?string,
 *     action: ?string,
 *     status: ?int,
 *     request_id: ?string,
 *     start_time: ?string,
 *     end_time: ?string,
 *     sort_by: string,
 *     sort_dir: 'asc'|'desc'
 * }
 */
final class LoginLogListValidator
{
    /**
     * @param array<string, mixed> $input
     * @return LoginLogListFilters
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
            foreach ($e->errors() as $field => $messages) {
                $errors[$field] = $messages;
            }
        }

        $username = self::parseOptionalString($input, 'username', 64, $errors);
        $clientIp = self::parseOptionalString($input, 'client_ip', 45, $errors);
        $requestId = self::parseOptionalString($input, 'request_id', 64, $errors);

        $action = null;
        if (array_key_exists('action', $input) && $input['action'] !== null && $input['action'] !== '') {
            if (!is_string($input['action']) || !in_array(strtolower(trim($input['action'])), ['login', 'logout'], true)) {
                $errors['action'][] = Translator::trans('custom_rules.login_action_enum', [], 'ops_validation');
            } else {
                $action = strtolower(trim($input['action']));
            }
        }

        $status = null;
        if (array_key_exists('status', $input) && $input['status'] !== null && $input['status'] !== '') {
            if (is_int($input['status']) && ($input['status'] === 0 || $input['status'] === 1)) {
                $status = $input['status'];
            } elseif (is_string($input['status']) && in_array(trim($input['status']), ['0', '1'], true)) {
                $status = (int) trim($input['status']);
            } else {
                $errors['status'][] = Translator::trans('custom_rules.status_binary', [], 'ops_validation');
            }
        }

        $range = AuditTimeRangeValidator::parseRange($input, $errors);

        $sortBy = LoginLogTable::COL_CREATED_AT;
        if (array_key_exists('sort_by', $input) && $input['sort_by'] !== null && $input['sort_by'] !== '') {
            if (!is_string($input['sort_by']) || !in_array(trim($input['sort_by']), LoginLogTable::SORTABLE_COLUMNS, true)) {
                $errors['sort_by'][] = Translator::trans('custom_rules.sort_by_invalid', [], 'ops_validation');
            } else {
                $sortBy = trim($input['sort_by']);
            }
        }

        /** @var 'asc'|'desc' $sortDir */
        $sortDir = 'desc';
        if (array_key_exists('sort_dir', $input) && $input['sort_dir'] !== null && $input['sort_dir'] !== '') {
            if (!is_string($input['sort_dir']) || !in_array(strtolower(trim($input['sort_dir'])), ['asc', 'desc'], true)) {
                $errors['sort_dir'][] = Translator::trans('custom_rules.sort_dir_enum', [], 'ops_validation');
            } else {
                $sortDir = strtolower(trim($input['sort_dir'])) === 'asc' ? 'asc' : 'desc';
            }
        }

        if ($errors !== []) {
            $firstGroup = reset($errors);
            $firstMessage = $firstGroup[0] ?? Translator::trans('http.validation_failed');

            throw new ValidationException($firstMessage, $errors);
        }

        return [
            'page' => $page,
            'page_size' => $pageSize,
            'username' => $username,
            'client_ip' => $clientIp,
            'action' => $action,
            'status' => $status,
            'request_id' => $requestId,
            'start_time' => $range['start_time'],
            'end_time' => $range['end_time'],
            'sort_by' => $sortBy,
            'sort_dir' => $sortDir,
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @param array<string, list<string>> $errors
     */
    private static function parseOptionalString(array $input, string $field, int $maxLength, array &$errors): ?string
    {
        if (!array_key_exists($field, $input) || $input[$field] === null) {
            return null;
        }
        if (!is_string($input[$field])) {
            $fieldLabel = Translator::trans('attributes.' . $field, [], 'ops_validation');
            $errors[$field][] = Translator::trans('custom_rules.string_required', ['field' => $fieldLabel], 'ops_validation');

            return null;
        }
        $trimmed = trim($input[$field]);
        if ($trimmed === '') {
            return null;
        }
        if (mb_strlen($trimmed, 'UTF-8') > $maxLength) {
            $fieldLabel = Translator::trans('attributes.' . $field, [], 'ops_validation');
            $errors[$field][] = Translator::trans(
                'custom_rules.max_length',
                ['field' => $fieldLabel, 'max' => $maxLength],
                'ops_validation'
            );

            return null;
        }

        return $trimmed;
    }
}
