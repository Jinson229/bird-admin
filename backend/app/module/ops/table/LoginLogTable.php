<?php

declare(strict_types=1);

namespace app\module\ops\table;

use app\common\database\BaseTable;
use app\common\http\JsonSerializer;
use DateTimeImmutable;
use DateTimeZone;

/**
 * 管理员登录/登出审计日志静态无状态表类（只追加不可变，统一使用 created_at 时间列）。
 * 严格隔离列表摘要列 LIST_COLUMNS（不含 user_agent）与详情全列 DETAIL_COLUMNS，防列表载荷绕过详情权限。
 */
final class LoginLogTable extends BaseTable
{
    public const string TABLE = 'ops_login_log';

    public const string PK = 'id';

    public const string COL_ID = 'id';

    public const string COL_USER_ID = 'user_id';

    public const string COL_USERNAME = 'username';

    public const string COL_ACTION = 'action';

    public const string COL_STATUS = 'status';

    public const string COL_REASON = 'reason';

    public const string COL_CLIENT_IP = 'client_ip';

    public const string COL_USER_AGENT = 'user_agent';

    public const string COL_REQUEST_ID = 'request_id';

    public const string COL_CREATED_AT = 'created_at';

    /** @var list<string> 列表摘要列：不含长 user_agent */
    public const array LIST_COLUMNS = [
        self::COL_ID,
        self::COL_USER_ID,
        self::COL_USERNAME,
        self::COL_ACTION,
        self::COL_STATUS,
        self::COL_REASON,
        self::COL_CLIENT_IP,
        self::COL_REQUEST_ID,
        self::COL_CREATED_AT,
    ];

    /** @var list<string> 详情全列 */
    public const array DETAIL_COLUMNS = [
        self::COL_ID,
        self::COL_USER_ID,
        self::COL_USERNAME,
        self::COL_ACTION,
        self::COL_STATUS,
        self::COL_REASON,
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
        self::COL_ACTION,
        self::COL_STATUS,
        self::COL_REASON,
        self::COL_CLIENT_IP,
        self::COL_USER_AGENT,
        self::COL_REQUEST_ID,
        self::COL_CREATED_AT,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::COL_ID,
        self::COL_CREATED_AT,
        self::COL_STATUS,
    ];

    /**
     * 统计 created_at 早于指定截止时间的记录数（供 ops:prune-logs --dry-run 演练统计）。
     */
    public static function countOlderThan(string $cutoffDbDateTime): int
    {
        return (int) self::query()
            ->where(self::COL_CREATED_AT, '<', $cutoffDbDateTime)
            ->count();
    }

    /**
     * 按主键分块循环清理 created_at 早于截止时间的过期登录日志，避免长事务锁表与全表内存加载。
     */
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
     * 规范化列表摘要行（严禁包含 user_agent）。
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
            self::COL_ACTION => (string) ($row[self::COL_ACTION] ?? 'login'),
            self::COL_STATUS => (int) ($row[self::COL_STATUS] ?? 0),
            self::COL_REASON => (string) ($row[self::COL_REASON] ?? ''),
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
     * 规范化详情行（额外包含 user_agent）。
     *
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    public static function normalizeDetailRow(array $row, ?string $nickname = null): array
    {
        $base = self::normalizeListRow($row, $nickname);
        $base[self::COL_USER_AGENT] = (string) ($row[self::COL_USER_AGENT] ?? '');

        return $base;
    }

    public static function nowDateTime(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)))
            ->format('Y-m-d H:i:s');
    }

    public static function escapeLike(string $value): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $value);
    }
}
