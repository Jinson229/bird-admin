<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;

/**
 * 角色自定义数据权限部门关联表 sys_role_dept 的无状态静态表类。
 */
final class RoleDeptTable extends BaseTable
{
    public const string TABLE = 'sys_role_dept';

    public const string PK = 'role_id';

    public const string ROLE_ID = 'role_id';

    public const string DEPT_ID = 'dept_id';

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [
        self::ROLE_ID,
        self::DEPT_ID,
    ];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::ROLE_ID,
        self::DEPT_ID,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::ROLE_ID,
        self::DEPT_ID,
    ];

    /**
     * @return list<int>
     */
    public static function findDeptIdsByRoleId(int $roleId): array
    {
        return self::findDeptIdsByRoleIds([$roleId]);
    }

    /**
     * 按角色 ID 集合单次 SQL 查询去重后的自定义授权部门 ID 列表。
     *
     * @param list<int> $roleIds
     * @return list<int>
     */
    public static function findDeptIdsByRoleIds(array $roleIds): array
    {
        $unique = [];
        foreach ($roleIds as $rid) {
            if ($rid > 0) {
                $unique[$rid] = $rid;
            }
        }
        if ($unique === []) {
            return [];
        }

        $rows = self::query([self::DEPT_ID])
            ->whereIn(self::ROLE_ID, array_values($unique))
            ->orderBy(self::DEPT_ID, 'asc')
            ->get();

        $deptIds = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $did = (int) $arr[self::DEPT_ID];
                $deptIds[$did] = $did;
            }
        }

        return array_values($deptIds);
    }

    /**
     * 在部门删除事务（已持有 sys_dept 排他锁）内加共享锁检查是否存在角色自定义数据权限引用。
     */
    public static function existsByDeptIdForShare(int $deptId): bool
    {
        $row = self::query([self::ROLE_ID])
            ->where(self::DEPT_ID, $deptId)
            ->sharedLock()
            ->first();

        return $row !== null;
    }

    /**
     * @param list<int> $deptIds
     */
    public static function replaceForRole(int $roleId, array $deptIds): void
    {
        self::deleteWhere([self::ROLE_ID => $roleId]);

        $unique = [];
        foreach ($deptIds as $did) {
            if ($did > 0) {
                $unique[$did] = $did;
            }
        }
        sort($unique);

        foreach ($unique as $did) {
            self::insert([
                self::ROLE_ID => $roleId,
                self::DEPT_ID => $did,
            ]);
        }
    }

    public static function deleteByRoleId(int $roleId): int
    {
        return self::deleteWhere([self::ROLE_ID => $roleId]);
    }
}
