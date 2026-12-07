<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;

/**
 * RBAC 全局权限版本号单行表 sys_rbac_meta 的无状态静态表类。
 * 每次角色、用户角色/部门、菜单或部门树变更时在同一写事务内原子自增 rbac_version，
 * 供鉴权热路径单行主键点查对比，实现毫秒级全站强一致缓存失效。
 */
final class RbacMetaTable extends BaseTable
{
    public const string TABLE = 'sys_rbac_meta';

    public const string PK = 'id';

    public const int SINGLETON_ID = 1;

    public const string ID = 'id';

    public const string RBAC_VERSION = 'rbac_version';

    public const string UPDATED_AT = 'updated_at';

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [
        self::ID,
        self::RBAC_VERSION,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::ID,
        self::RBAC_VERSION,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::ID,
    ];

    /**
     * 读取当前权威全局 RBAC 版本号（单行主键点查；尚未初始化行时兜底返回 1）。
     */
    public static function currentVersion(): int
    {
        $row = self::find(self::SINGLETON_ID, [self::RBAC_VERSION]);
        if ($row === null) {
            return 1;
        }

        $version = (int) ($row[self::RBAC_VERSION] ?? 1);

        return $version > 0 ? $version : 1;
    }

    /**
     * 在当前数据库事务内原子递增全局 RBAC 版本号（表尾统一作为锁序最后一环，避免跨表锁反转）。
     */
    public static function bumpVersion(): int
    {
        $now = date('Y-m-d H:i:s');
        $affected = self::atomicIncrementWhere(
            [self::ID => self::SINGLETON_ID],
            self::RBAC_VERSION,
            1,
            [self::UPDATED_AT => $now]
        );

        if ($affected === 0) {
            self::insert([
                self::ID => self::SINGLETON_ID,
                self::RBAC_VERSION => 2,
                self::UPDATED_AT => $now,
            ]);

            return 2;
        }

        return self::currentVersion();
    }
}
