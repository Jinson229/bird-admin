<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;

/**
 * 管理员与角色关联表 sys_user_role 的无状态静态表类。
 * 提供批量按用户 ID 查询角色、按角色 ID 反查用户与受控替换/清理方法。
 */
final class UserRoleTable extends BaseTable
{
    public const string TABLE = 'sys_user_role';

    public const string PK = 'user_id';

    public const string USER_ID = 'user_id';

    public const string ROLE_ID = 'role_id';

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [
        self::USER_ID,
        self::ROLE_ID,
    ];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::USER_ID,
        self::ROLE_ID,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::USER_ID,
        self::ROLE_ID,
    ];

    /**
     * @return list<int>
     */
    public static function findRoleIdsByUserId(int $userId, bool $forShare = false): array
    {
        $query = self::query([self::ROLE_ID])
            ->where(self::USER_ID, $userId)
            ->orderBy(self::ROLE_ID, 'asc');
        if ($forShare) {
            $query->sharedLock();
        }
        $rows = $query->get();

        $ids = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $ids[] = (int) $arr[self::ROLE_ID];
            }
        }

        return $ids;
    }

    /**
     * 按管理员 ID 集合单次 SQL 批量查询每个用户绑定的 role_id 列表（防 N+1）。
     *
     * @param list<int> $userIds
     * @return array<int, list<int>>
     */
    public static function findRoleIdsByUserIds(array $userIds): array
    {
        $unique = [];
        foreach ($userIds as $uid) {
            if ($uid > 0) {
                $unique[$uid] = $uid;
            }
        }
        if ($unique === []) {
            return [];
        }

        $rows = self::query([self::USER_ID, self::ROLE_ID])
            ->whereIn(self::USER_ID, array_values($unique))
            ->orderBy(self::ROLE_ID, 'asc')
            ->get();

        /** @var array<int, list<int>> $grouped */
        $grouped = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr === null) {
                continue;
            }
            $uid = (int) $arr[self::USER_ID];
            $grouped[$uid][] = (int) $arr[self::ROLE_ID];
        }

        return $grouped;
    }

    /**
     * 按角色 ID 查询所有关联的管理员 ID 集合（用于用户列表按 role_id 筛选）。
     *
     * @return list<int>
     */
    public static function findUserIdsByRoleId(int $roleId, bool $forShare = false): array
    {
        $query = self::query([self::USER_ID])
            ->where(self::ROLE_ID, $roleId)
            ->orderBy(self::USER_ID, 'asc');
        if ($forShare) {
            $query->sharedLock();
        }
        $rows = $query->get();

        $ids = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $ids[] = (int) $arr[self::USER_ID];
            }
        }

        return $ids;
    }

    /**
     * 在角色删除事务（已持有 sys_role 排他锁）内对关联记录加共享锁核查是否存在管理员引用，防止悬空 role_id。
     */
    public static function existsByRoleIdForShare(int $roleId): bool
    {
        $row = self::query([self::USER_ID])
            ->where(self::ROLE_ID, $roleId)
            ->sharedLock()
            ->first();

        return $row !== null;
    }

    /**
     * 在事务内原子替换某管理员的角色关联集合。
     *
     * @param list<int> $roleIds
     */
    public static function replaceForUser(int $userId, array $roleIds): void
    {
        self::deleteWhere([self::USER_ID => $userId]);

        $unique = [];
        foreach ($roleIds as $rid) {
            if ($rid > 0) {
                $unique[$rid] = $rid;
            }
        }
        sort($unique);

        foreach ($unique as $rid) {
            self::insert([
                self::USER_ID => $userId,
                self::ROLE_ID => $rid,
            ]);
        }
    }

    public static function deleteByUserId(int $userId): int
    {
        return self::deleteWhere([self::USER_ID => $userId]);
    }
}
