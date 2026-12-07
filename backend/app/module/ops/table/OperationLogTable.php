<?php

declare(strict_types=1);

namespace app\module\ops\table;

use app\common\database\BaseTable;
use app\common\http\JsonSerializer;

/**
 * 后台操作审计日志静态无状态表类（只追加不可变，统一使用 created_at 时间列）。
 * 严格隔离列表摘要列 LIST_COLUMNS（严禁返回 request_query/request_body/error_message/user_agent）
 * 与详情全列 DETAIL_COLUMNS，避免仅持 list 权限绕过 view 权限读取请求参数与错误明细。
 */
final class OperationLogTable extends BaseTable
{
    public const string TABLE = 'ops_operation_log';

    public const string PK = 'id';

    public const string COL_ID = 'id';

    public const string COL_USER_ID = 'user_id';

    public const string COL_USERNAME = 'username';

    public const string COL_METHOD = 'method';

    public const string COL_PATH = 'path';

    public const string COL_ROUTE_NAME = 'route_name';

    public const string COL_PERMISSION_CODE = 'permission_code';

    public const string COL_ACTION_LABEL = 'action_label';

    public const string COL_REQUEST_QUERY = 'request_query';

    public const string COL_REQUEST_BODY = 'request_body';

    public const string COL_HTTP_STATUS = 'http_status';

    public const string COL_RESPONSE_CODE = 'response_code';

    public const string COL_ERROR_MESSAGE = 'error_message';

    public const string COL_DURATION_MS = 'duration_ms';

    public const string COL_CLIENT_IP = 'client_ip';

    public const string COL_USER_AGENT = 'user_agent';

    public const string COL_REQUEST_ID = 'request_id';

    public const string COL_CREATED_AT = 'created_at';

    /** @var list<string> 列表摘要列：严格排除 request_query / request_body / error_message / user_agent */
    public const array LIST_COLUMNS = [
        self::COL_ID,
        self::COL_USER_ID,
        self::COL_USERNAME,
        self::COL_METHOD,
        self::COL_PATH,
        self::COL_ROUTE_NAME,
        self::COL_PERMISSION_CODE,
        self::COL_ACTION_LABEL,
        self::COL_HTTP_STATUS,
        self::COL_RESPONSE_CODE,
        self::COL_DURATION_MS,
        self::COL_CLIENT_IP,
        self::COL_REQUEST_ID,
        self::COL_CREATED_AT,
    ];

    /** @var list<string> 详情全列 */
    public const array DETAIL_COLUMNS = [
        self::COL_ID,
        self::COL_USER_ID,
        self::COL_USERNAME,
        self::COL_METHOD,
        self::COL_PATH,
        self::COL_ROUTE_NAME,
        self::COL_PERMISSION_CODE,
        self::COL_ACTION_LABEL,
        self::COL_REQUEST_QUERY,
        self::COL_REQUEST_BODY,
        self::COL_HTTP_STATUS,
        self::COL_RESPONSE_CODE,
        self::COL_ERROR_MESSAGE,
        self::COL_DURATION_MS,
        self::COL_CLIENT_IP,
        self::COL_USER_AGENT,
        self::COL_REQUEST_ID,
        self::COL_CREATED_AT,
    ];

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = self::LIST_COLUMNS;

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::COL_USER_ID,
        self::COL_USERNAME,
        self::COL_METHOD,
        self::COL_PATH,
        self::COL_ROUTE_NAME,
        self::COL_PERMISSION_CODE,
        self::COL_ACTION_LABEL,
        self::COL_REQUEST_QUERY,
        self::COL_REQUEST_BODY,
        self::COL_HTTP_STATUS,
        self::COL_RESPONSE_CODE,
        self::COL_ERROR_MESSAGE,
        self::COL_DURATION_MS,
        self::COL_CLIENT_IP,
        self::COL_USER_AGENT,
        self::COL_REQUEST_ID,
        self::COL_CREATED_AT,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::COL_ID,
        self::COL_CREATED_AT,
        self::COL_DURATION_MS,
        self::COL_HTTP_STATUS,
    ];

    public static function countOlderThan(string $cutoffDbDateTime): int
    {
        return (int) self::query()
            ->where(self::COL_CREATED_AT, '<', $cutoffDbDateTime)
            ->count();
    }

    public static function deleteOlderThanInChunks(string $cutoffDbDateTime, int $chunkSize = 1000): int
    {
        $batchSize = max(1, $chunkSize);
        $deletedTotal = 0;

        while (true) {
            $rows = self::query()
                ->where(self::COL_CREATED_AT, '<', $cutoffDbDateTime)
                ->orderBy(self::COL_ID, 'asc')
                ->limit($batchSize)
                ->get([self::COL_ID]);

            $ids = [];
            foreach ($rows as $row) {
                $arr = self::rowToArray($row);
                if ($arr !== null && isset($arr[self::COL_ID]) && is_numeric($arr[self::COL_ID])) {
                    $ids[] = (int) $arr[self::COL_ID];
                }
            }

            if ($ids === []) {
                break;
            }

            $deleted = self::deleteByIds($ids);
            $deletedTotal += $deleted;
            if ($deleted === 0 || count($ids) < $batchSize) {
                break;
            }
        }

        return $deletedTotal;
    }

    /**
     * 规范化列表摘要行（严禁包含 request_query/request_body/error_message/user_agent）。
     *
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    public static function normalizeListRow(array $row, ?string $nickname = null): array
    {
        return [
            self::COL_ID => isset($row[self::COL_ID]) && is_numeric($row[self::COL_ID])
                ? (int) $row[self::COL_ID]
                : 0,
            self::COL_USER_ID => isset($row[self::COL_USER_ID]) && is_numeric($row[self::COL_USER_ID])
                ? (int) $row[self::COL_USER_ID]
                : null,
            self::COL_USERNAME => (string) ($row[self::COL_USERNAME] ?? ''),
            'nickname' => $nickname,
            self::COL_METHOD => (string) ($row[self::COL_METHOD] ?? ''),
            self::COL_PATH => (string) ($row[self::COL_PATH] ?? ''),
            self::COL_ROUTE_NAME => isset($row[self::COL_ROUTE_NAME]) && is_string($row[self::COL_ROUTE_NAME]) && $row[self::COL_ROUTE_NAME] !== ''
                ? $row[self::COL_ROUTE_NAME]
                : null,
            self::COL_PERMISSION_CODE => isset($row[self::COL_PERMISSION_CODE]) && is_string($row[self::COL_PERMISSION_CODE]) && $row[self::COL_PERMISSION_CODE] !== ''
                ? $row[self::COL_PERMISSION_CODE]
                : null,
            self::COL_ACTION_LABEL => (string) ($row[self::COL_ACTION_LABEL] ?? ''),
            self::COL_HTTP_STATUS => (int) ($row[self::COL_HTTP_STATUS] ?? 0),
            self::COL_RESPONSE_CODE => (int) ($row[self::COL_RESPONSE_CODE] ?? 0),
            self::COL_DURATION_MS => (int) ($row[self::COL_DURATION_MS] ?? 0),
            self::COL_CLIENT_IP => (string) ($row[self::COL_CLIENT_IP] ?? ''),
            self::COL_REQUEST_ID => isset($row[self::COL_REQUEST_ID]) && is_string($row[self::COL_REQUEST_ID]) && $row[self::COL_REQUEST_ID] !== ''
                ? $row[self::COL_REQUEST_ID]
                : null,
            self::COL_CREATED_AT => JsonSerializer::formatDateTime(
                isset($row[self::COL_CREATED_AT]) && is_string($row[self::COL_CREATED_AT]) ? $row[self::COL_CREATED_AT] : null
            ),
        ];
    }

    /**
     * 规范化详情行（额外包含脱敏合法 JSON 字符串 request_query/request_body、error_message 与 user_agent）。
     *
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    public static function normalizeDetailRow(array $row, ?string $nickname = null): array
    {
        $base = self::normalizeListRow($row, $nickname);
        $base[self::COL_REQUEST_QUERY] = isset($row[self::COL_REQUEST_QUERY]) && is_string($row[self::COL_REQUEST_QUERY])
            ? $row[self::COL_REQUEST_QUERY]
            : null;
        $base[self::COL_REQUEST_BODY] = isset($row[self::COL_REQUEST_BODY]) && is_string($row[self::COL_REQUEST_BODY])
            ? $row[self::COL_REQUEST_BODY]
            : null;
        $base[self::COL_ERROR_MESSAGE] = (string) ($row[self::COL_ERROR_MESSAGE] ?? '');
        $base[self::COL_USER_AGENT] = (string) ($row[self::COL_USER_AGENT] ?? '');

        return $base;
    }

    public static function escapeLike(string $value): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $value);
    }
}
