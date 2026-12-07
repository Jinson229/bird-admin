<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;
use app\common\http\JsonSerializer;
use app\module\system\enum\MenuType;
use app\module\system\enum\UserStatus;

/**
 * 动态菜单与权限节点表 sys_menu 的无状态静态表类。
 * 集中声明列常量、白名单与排他锁/按 code 定位/导航查询方法。
 *
 * @phpstan-type NormalizedMenuRow array{
 *     id: int,
 *     parent_id: int|null,
 *     code: string,
 *     type: int,
 *     title: string,
 *     icon: string|null,
 *     route_path: string|null,
 *     permission_code: string|null,
 *     sort: int,
 *     visible: bool,
 *     status: int,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 */
final class MenuTable extends BaseTable
{
    public const string TABLE = 'sys_menu';

    public const string PK = 'id';

    public const string ID = 'id';

    public const string PARENT_ID = 'parent_id';

    public const string CODE = 'code';

    public const string TYPE = 'type';

    public const string TITLE = 'title';

    public const string ICON = 'icon';

    public const string ROUTE_PATH = 'route_path';

    public const string PERMISSION_CODE = 'permission_code';

    public const string SORT = 'sort';

    public const string VISIBLE = 'visible';

    public const string STATUS = 'status';

    public const string CREATED_AT = 'created_at';

    public const string UPDATED_AT = 'updated_at';

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [
        self::ID,
        self::PARENT_ID,
        self::CODE,
        self::TYPE,
        self::TITLE,
        self::ICON,
        self::ROUTE_PATH,
        self::PERMISSION_CODE,
        self::SORT,
        self::VISIBLE,
        self::STATUS,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [
        self::PARENT_ID,
        self::CODE,
        self::TYPE,
        self::TITLE,
        self::ICON,
        self::ROUTE_PATH,
        self::PERMISSION_CODE,
        self::SORT,
        self::VISIBLE,
        self::STATUS,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::ID,
        self::SORT,
        self::TYPE,
        self::STATUS,
        self::CREATED_AT,
    ];

    /**
     * 按同级排序号升序、主键升序稳定读取全部菜单行。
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
     * 读取全部目录与页面菜单节点（含禁用/隐藏，供导航算法自顶向下截断禁用/隐藏祖先子树）。
     *
     * @return list<array<string, mixed>>
     */
    public static function findAllOrderedForNavigation(): array
    {
        $rows = self::query()
            ->whereIn(self::TYPE, [MenuType::DIRECTORY->value, MenuType::MENU->value])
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
     * 在写事务内按固定主键升序排他锁定全部菜单行，统一用于 CRUD 与命令行同步的结构不变量校验。
     *
     * @return array<int, array<string, mixed>>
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
     * 按主键升序对全部菜单行加共享锁（FOR SHARE），用于角色授权核验菜单存在性及计算祖先链生效权限码，
     * 与菜单删除排他锁互斥以防并发删除造成悬空 menu_id。
     *
     * @return array<int, array<string, mixed>>
     */
    public static function lockAllForShare(): array
    {
        $rows = self::query()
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
     * @return array<string, mixed>|null
     */
    public static function findByCode(string $code): ?array
    {
        $row = self::query()
            ->where(self::CODE, $code)
            ->first();

        return self::rowToArray($row);
    }

    /**
     * 规范化单行菜单记录（布尔型 visible、显式 null 与 ISO 8601 时间格式）。
     *
     * @param array<string, mixed> $row
     * @return NormalizedMenuRow
     */
    public static function normalizeRow(array $row): array
    {
        return [
            'id' => (int) ($row[self::ID] ?? 0),
            'parent_id' => isset($row[self::PARENT_ID]) ? (int) $row[self::PARENT_ID] : null,
            'code' => (string) ($row[self::CODE] ?? ''),
            'type' => (int) ($row[self::TYPE] ?? MenuType::MENU->value),
            'title' => (string) ($row[self::TITLE] ?? ''),
            'icon' => isset($row[self::ICON]) ? (string) $row[self::ICON] : null,
            'route_path' => isset($row[self::ROUTE_PATH]) ? (string) $row[self::ROUTE_PATH] : null,
            'permission_code' => isset($row[self::PERMISSION_CODE]) ? (string) $row[self::PERMISSION_CODE] : null,
            'sort' => (int) ($row[self::SORT] ?? 0),
            'visible' => (bool) ($row[self::VISIBLE] ?? true),
            'status' => (int) ($row[self::STATUS] ?? UserStatus::ENABLED->value),
            'created_at' => JsonSerializer::formatDateTime(is_string($row[self::CREATED_AT] ?? null) ? $row[self::CREATED_AT] : null),
            'updated_at' => JsonSerializer::formatDateTime(is_string($row[self::UPDATED_AT] ?? null) ? $row[self::UPDATED_AT] : null),
        ];
    }
}
