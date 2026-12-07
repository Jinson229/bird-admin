<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;
use app\common\http\JsonSerializer;
use app\module\system\enum\UserStatus;

/**
 * 组织架构部门表 sys_dept 的无状态静态表类。
 * 集中声明列常量、白名单与物化路径前缀子树查询/排他锁/共享锁方法，不暴露生成列 parent_id_key。
 *
 * @phpstan-type NormalizedDeptRow array{
 *     id: int,
 *     parent_id: int|null,
 *     ancestors: string,
 *     name: string,
 *     sort: int,
 *     status: int,
 *     remark: string,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 * @phpstan-type DeptSummaryRow array{
 *     id: int,
 *     parent_id: int|null,
 *     name: string,
 *     status: int
 * }
 */
final class DeptTable extends BaseTable
{
    public const string TABLE = 'sys_dept';

    public const string PK = 'id';

    public const string ID = 'id';

    public const string PARENT_ID = 'parent_id';

    public const string ANCESTORS = 'ancestors';

    public const string NAME = 'name';

    public const string SORT = 'sort';

    public const string STATUS = 'status';

    public const string REMARK = 'remark';

    public const string CREATED_AT = 'created_at';

    public const string UPDATED_AT = 'updated_at';

    /** 最大物化路径字节长度（与 sys_dept.ancestors VARCHAR(512) 一致）。 */
    public const int MAX_ANCESTORS_LENGTH = 512;

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [
        self::ID,
        self::PARENT_ID,
        self::ANCESTORS,
        self::NAME,
        self::SORT,
        self::STATUS,
        self::REMARK,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::PARENT_ID,
        self::ANCESTORS,
        self::NAME,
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
        self::NAME,
        self::STATUS,
        self::CREATED_AT,
    ];

    /**
     * 按同级排序号升序、主键升序稳定读取全部部门行。
     *
     * @return list<array<string, mixed>>
     */
    public static function listAllOrdered(): array
    {
        $rows = self::query()
            ->orderBy(self::SORT, 'asc')
            ->orderBy(self::ID, 'asc')
            ->get();

        $result = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $result[] = $arr;
            }
        }

        return $result;
    }

    /**
     * 在写事务内按固定主键升序排他锁定全部部门行，统一作为树变更第一把锁以防双连接并发成环与死锁。
     *
     * @return array<int, array<string, mixed>> 以部门 id 为键
     */
    public static function lockAllForUpdate(): array
    {
        $rows = self::query()
            ->orderBy(self::ID, 'asc')
            ->lockForUpdate()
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

    /**
     * 授权写事务先锁完整部门树，保障按目标部门展开的范围在校验期间稳定。
     *
     * @return array<int, array<string, mixed>>
     */
    public static function lockAllForShare(): array
    {
        $rows = self::query()->orderBy(self::ID, 'asc')->sharedLock()->get();
        $indexed = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $indexed[(int) $arr[self::ID]] = $arr;
            }
        }

        return $indexed;
    }

    /**
     * 对单个目标部门加共享锁（FOR SHARE），与部门删除/编辑的排他锁互斥，用于用户绑定 dept_id 防止悬空引用。
     *
     * @return array<string, mixed>|null
     */
    public static function lockByIdForShare(int $id): ?array
    {
        $row = self::query()
            ->where(self::ID, $id)
            ->sharedLock()
            ->first();

        return self::rowToArray($row);
    }

    /**
     * 按主键升序对目标部门集合加共享锁（FOR SHARE），用于角色绑定自定义数据权限部门防并发删除悬空。
     *
     * @param list<int> $ids
     * @return array<int, array<string, mixed>>
     */
    public static function lockByIdsForShare(array $ids): array
    {
        $unique = [];
        foreach ($ids as $id) {
            if ($id > 0) {
                $unique[$id] = $id;
            }
        }
        if ($unique === []) {
            return [];
        }
        sort($unique);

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

    /**
     * 依据首尾斜杠物化路径前缀一次性查询自身及全部子孙部门 ID（若目标不存在返回空数组）。
     *
     * @return list<int>
     */
    public static function findDescendantIds(int $deptId): array
    {
        $target = self::find($deptId, [self::ID, self::ANCESTORS]);
        if ($target === null) {
            return [];
        }

        $prefix = ((string) $target[self::ANCESTORS]) . $deptId . '/';
        $escapedPrefix = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $prefix);

        $rows = self::query([self::ID])
            ->where(self::ANCESTORS, 'like', $escapedPrefix . '%')
            ->orderBy(self::ID, 'asc')
            ->get();

        $ids = [$deptId];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $ids[] = (int) $arr[self::ID];
            }
        }

        return $ids;
    }

    /**
     * 批量按部门 ID 集合一次性查询部门名称映射（自动去重，空数组短路不查库，防止 N+1 查询）。
     *
     * @param list<int> $ids
     * @return array<int, string>
     */
    public static function findNamesByIds(array $ids): array
    {
        $uniqueIds = array_values(array_unique(array_filter($ids, static fn(int $id): bool => $id > 0)));
        if ($uniqueIds === []) {
            return [];
        }

        $rows = self::query([self::ID, self::NAME])
            ->whereIn(self::ID, $uniqueIds)
            ->get();

        $names = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $names[(int) $arr[self::ID]] = (string) $arr[self::NAME];
            }
        }

        return $names;
    }

    /**
     * 批量按部门 ID 集合查询脱敏摘要映射（供跨模块 DeptApi 复用）。
     *
     * @param list<int> $ids
     * @return array<int, DeptSummaryRow>
     */
    public static function findSummariesByIds(array $ids): array
    {
        $uniqueIds = array_values(array_unique(array_filter($ids, static fn(int $id): bool => $id > 0)));
        if ($uniqueIds === []) {
            return [];
        }

        $rows = self::query([self::ID, self::PARENT_ID, self::NAME, self::STATUS])
            ->whereIn(self::ID, $uniqueIds)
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
                'parent_id' => $arr[self::PARENT_ID] !== null ? (int) $arr[self::PARENT_ID] : null,
                'name' => (string) $arr[self::NAME],
                'status' => (int) $arr[self::STATUS],
            ];
        }

        return $map;
    }

    /**
     * 规范化单行部门记录（统一整型/可空字段与 ISO 8601 时间格式）。
     *
     * @param array<string, mixed> $row
     * @return NormalizedDeptRow
     */
    public static function normalizeRow(array $row): array
    {
        return [
            'id' => (int) ($row[self::ID] ?? 0),
            'parent_id' => isset($row[self::PARENT_ID]) ? (int) $row[self::PARENT_ID] : null,
            'ancestors' => (string) ($row[self::ANCESTORS] ?? '/'),
            'name' => (string) ($row[self::NAME] ?? ''),
            'sort' => (int) ($row[self::SORT] ?? 0),
            'status' => (int) ($row[self::STATUS] ?? UserStatus::ENABLED->value),
            'remark' => (string) ($row[self::REMARK] ?? ''),
            'created_at' => JsonSerializer::formatDateTime(is_string($row[self::CREATED_AT] ?? null) ? $row[self::CREATED_AT] : null),
            'updated_at' => JsonSerializer::formatDateTime(is_string($row[self::UPDATED_AT] ?? null) ? $row[self::UPDATED_AT] : null),
        ];
    }
}
