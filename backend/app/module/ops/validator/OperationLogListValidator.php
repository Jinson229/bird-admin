<?php

declare(strict_types=1);

namespace app\module\ops\validator;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\PaginationValidator;
use app\module\ops\table\OperationLogTable;

/**
 * 操作审计日志分页列表查询参数校验器（分页 1..100 边界、方法/状态码/闭区间时间段与排序白名单）。
 *
 * @phpstan-type OperationLogListFilters array{
 *     page: int,
 *     page_size: int,
 *     username: ?string,
 *     method: ?string,
 *     path: ?string,
 *     route_name: ?string,
 *     permission_code: ?string,
 *     http_status: ?int,
 *     request_id: ?string,
 *     start_time: ?string,
 *     end_time: ?string,
 *     sort_by: string,
 *     sort_dir: 'asc'|'desc'
 * }
 */
final class OperationLogListValidator
{
    /** @var list<string> */
    private const array ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

    /**
     * @param array<string, mixed> $input
     * @return OperationLogListFilters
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
        $path = self::parseOptionalString($input, 'path', 255, $errors);
        $routeName = self::parseOptionalString($input, 'route_name', 128, $errors);
        $permissionCode = self::parseOptionalString($input, 'permission_code', 128, $errors);
        $requestId = self::parseOptionalString($input, 'request_id', 64, $errors);

        $method = null;
        if (array_key_exists('method', $input) && $input['method'] !== null && $input['method'] !== '') {
            if (!is_string($input['method']) || !in_array(strtoupper(trim($input['method'])), self::ALLOWED_METHODS, true)) {
                $errors['method'][] = Translator::trans('custom_rules.method_enum', [], 'ops_validation');
            } else {
                $method = strtoupper(trim($input['method']));
            }
        }

        $httpStatus = null;
        if (array_key_exists('http_status', $input) && $input['http_status'] !== null && $input['http_status'] !== '') {
            $rawStatus = $input['http_status'];
            if (is_int($rawStatus) && $rawStatus >= 100 && $rawStatus <= 599) {
                $httpStatus = $rawStatus;
            } elseif (is_string($rawStatus) && preg_match('/^[1-5]\d{2}$/', trim($rawStatus)) === 1) {
                $httpStatus = (int) trim($rawStatus);
            } else {
                $errors['http_status'][] = Translator::trans('custom_rules.http_status_range', [], 'ops_validation');
            }
        }

        $range = AuditTimeRangeValidator::parseRange($input, $errors);

        $sortBy = OperationLogTable::COL_CREATED_AT;
        if (array_key_exists('sort_by', $input) && $input['sort_by'] !== null && $input['sort_by'] !== '') {
            if (!is_string($input['sort_by']) || !in_array(trim($input['sort_by']), OperationLogTable::SORTABLE_COLUMNS, true)) {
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
            'method' => $method,
            'path' => $path,
            'route_name' => $routeName,
            'permission_code' => $permissionCode,
            'http_status' => $httpStatus,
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
