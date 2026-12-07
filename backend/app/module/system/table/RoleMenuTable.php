<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;

/**
 * 角色与菜单权限关联表 sys_role_menu 的无状态静态表类。
 */
final class RoleMenuTable extends BaseTable
{
    public const string TABLE = 'sys_role_menu';

    public const string PK = 'role_id';

    public const string ROLE_ID = 'role_id';

    public const string MENU_ID = 'menu_id';

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [
        self::ROLE_ID,
        self::MENU_ID,
    ];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::ROLE_ID,
        self::MENU_ID,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::ROLE_ID,
        self::MENU_ID,
    ];

    /**
     * @return list<int>
     */
    public static function findMenuIdsByRoleId(int $roleId): array
    {
        return self::findMenuIdsByRoleIds([$roleId]);
    }

    /**
     * 按角色 ID 集合单次 SQL 查询去重后的菜单 ID 列表。
     *
     * @param list<int> $roleIds
     * @return list<int>
     */
    public static function findMenuIdsByRoleIds(array $roleIds): array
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

        $rows = self::query([self::MENU_ID])
            ->whereIn(self::ROLE_ID, array_values($unique))
            ->orderBy(self::MENU_ID, 'asc')
            ->get();

        $menuIds = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $mid = (int) $arr[self::MENU_ID];
                $menuIds[$mid] = $mid;
            }
        }

        return array_values($menuIds);
    }

    /**
     * 在菜单删除事务（已持有 sys_menu 排他锁）内加共享锁检查是否存在角色授权引用。
     */
    public static function existsByMenuIdForShare(int $menuId): bool
    {
        $row = self::query([self::ROLE_ID])
            ->where(self::MENU_ID, $menuId)
            ->sharedLock()
            ->first();

        return $row !== null;
    }

    /**
     * @param list<int> $menuIds
     */
    public static function replaceForRole(int $roleId, array $menuIds): void
    {
        self::deleteWhere([self::ROLE_ID => $roleId]);

        $unique = [];
        foreach ($menuIds as $mid) {
            if ($mid > 0) {
                $unique[$mid] = $mid;
            }
        }
        sort($unique);

        foreach ($unique as $mid) {
            self::insert([
                self::ROLE_ID => $roleId,
                self::MENU_ID => $mid,
            ]);
        }
    }

    public static function deleteByRoleId(int $roleId): int
    {
        return self::deleteWhere([self::ROLE_ID => $roleId]);
    }
}
