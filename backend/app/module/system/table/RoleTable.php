<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;
use app\common\http\JsonSerializer;
use app\module\system\enum\DataScopeType;
use app\module\system\enum\UserStatus;

/**
 * 角色主表 sys_role 的无状态静态表类。
 * 集中声明列常量、白名单、启用选项查询、共享/排他行锁及批量摘要查询方法。
 *
 * @phpstan-type NormalizedRoleRow array{
 *     id: int,
 *     code: string,
 *     name: string,
 *     data_scope: int,
 *     sort: int,
 *     status: int,
 *     remark: string,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 * @phpstan-type RoleSummaryRow array{
 *     id: int,
 *     code: string,
 *     name: string,
 *     data_scope: int,
 *     status: int
 * }
 */
final class RoleTable extends BaseTable
{
    public const string TABLE = 'sys_role';

    public const string PK = 'id';

    public const string ID = 'id';

    public const string CODE = 'code';

    public const string NAME = 'name';

    public const string DATA_SCOPE = 'data_scope';

    public const string SORT = 'sort';

    public const string STATUS = 'status';

    public const string REMARK = 'remark';

    public const string CREATED_AT = 'created_at';

    public const string UPDATED_AT = 'updated_at';

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [
        self::ID,
        self::CODE,
        self::NAME,
        self::DATA_SCOPE,
        self::SORT,
        self::STATUS,
        self::REMARK,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::CODE,
        self::NAME,
        self::DATA_SCOPE,
        self::SORT,
        self::STATUS,
        self::REMARK,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::ID,
        self::SORT,
        self::CODE,
        self::STATUS,
        self::CREATED_AT,
    ];

    public static function escapeLike(string $keyword): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $keyword);
    }

    /**
     * 在角色写事务内按主键加排他行锁（FOR UPDATE）。
     *
     * @return array<string, mixed>|null
     */
    public static function lockByIdForUpdate(int $id): ?array
    {
        $row = self::query()
            ->where(self::ID, $id)
            ->lockForUpdate()
            ->first();

        return self::rowToArray($row);
    }

    /**
     * 按主键升序对目标角色集合加共享锁（FOR SHARE），与角色删除排他锁互斥，用于用户分配角色防悬空引用。
     *
     * @param list<int> $ids
     * @return array<int, array<string, mixed>>
     */
    public static function lockByIdsForShare(array $ids): array
    {
        $unique = self::normalizePositiveIds($ids);
        if ($unique === []) {
            return [];
        }

        $rows = self::query()
            ->whereIn(self::ID, $unique)
            ->orderBy(self::ID, 'asc')
            ->sharedLock()
            ->get();

        $indexed = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $indexed[(int) $arr[self::ID]] = $arr;
            }
        }

        return $indexed;
    }

    public static function existsByCode(string $code): bool
    {
        return self::query([self::ID])
            ->where(self::CODE, $code)
            ->exists();
    }

    /**
     * 查询全部启用态角色最小选项列表（供用户分配角色下拉复用，按 sort ASC, id ASC 稳定排序）。
     *
     * @return list<array{id: int, code: string, name: string, data_scope: int}>
     */
    public static function listEnabledOptions(): array
    {
        $rows = self::query([self::ID, self::CODE, self::NAME, self::DATA_SCOPE])
            ->where(self::STATUS, UserStatus::ENABLED->value)
            ->orderBy(self::SORT, 'asc')
            ->orderBy(self::ID, 'asc')
            ->get();

        $result = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr === null) {
                continue;
            }
            $result[] = [
                'id' => (int) $arr[self::ID],
                'code' => (string) $arr[self::CODE],
                'name' => (string) $arr[self::NAME],
                'data_scope' => (int) $arr[self::DATA_SCOPE],
            ];
        }

        return $result;
    }

    /**
     * 按角色 ID 集合单次 SQL 批量查询脱敏角色摘要映射（空数组短路不查库）。
     *
     * @param list<int> $ids
     * @return array<int, RoleSummaryRow>
     */
    public static function findSummariesByIds(array $ids): array
    {
        $unique = self::normalizePositiveIds($ids);
        if ($unique === []) {
            return [];
        }

        $rows = self::query([self::ID, self::CODE, self::NAME, self::DATA_SCOPE, self::STATUS])
            ->whereIn(self::ID, $unique)
            ->orderBy(self::SORT, 'asc')
            ->orderBy(self::ID, 'asc')
            ->get();

        $map = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr === null) {
                continue;
            }
            $id = (int) $arr[self::ID];
            $map[$id] = [
                'id' => $id,
                'code' => (string) $arr[self::CODE],
                'name' => (string) $arr[self::NAME],
                'data_scope' => (int) $arr[self::DATA_SCOPE],
                'status' => (int) $arr[self::STATUS],
            ];
        }

        return $map;
    }

    /**
     * 规范化单行角色记录。
     *
     * @param array<string, mixed> $row
     * @return NormalizedRoleRow
     */
    public static function normalizeRow(array $row): array
    {
        return [
            'id' => (int) ($row[self::ID] ?? 0),
            'code' => (string) ($row[self::CODE] ?? ''),
            'name' => (string) ($row[self::NAME] ?? ''),
            'data_scope' => (int) ($row[self::DATA_SCOPE] ?? DataScopeType::SELF->value),
            'sort' => (int) ($row[self::SORT] ?? 0),
            'status' => (int) ($row[self::STATUS] ?? UserStatus::ENABLED->value),
            'remark' => (string) ($row[self::REMARK] ?? ''),
            'created_at' => JsonSerializer::formatDateTime(is_string($row[self::CREATED_AT] ?? null) ? $row[self::CREATED_AT] : null),
            'updated_at' => JsonSerializer::formatDateTime(is_string($row[self::UPDATED_AT] ?? null) ? $row[self::UPDATED_AT] : null),
        ];
    }

    /**
     * @param list<int> $ids
     * @return list<int>
     */
    private static function normalizePositiveIds(array $ids): array
    {
        $unique = [];
        foreach ($ids as $id) {
            if ($id > 0) {
                $unique[$id] = $id;
            }
        }
        $list = array_values($unique);
        sort($list);

        return $list;
    }
}
