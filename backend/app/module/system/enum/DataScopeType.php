<?php

declare(strict_types=1);

namespace app\module\system\enum;

/**
 * 5 档数据权限范围枚举：
 * 1 全部数据，2 本部门及以下，3 仅本部门，4 仅本人（默认最小权限），5 自定义部门。
 */
enum DataScopeType: int
{
    case ALL = 1;
    case DEPT_AND_CHILD = 2;
    case DEPT_ONLY = 3;
    case SELF = 4;
    case CUSTOM = 5;

    public function label(): string
    {
        return match ($this) {
            self::ALL => '全部数据',
            self::DEPT_AND_CHILD => '本部门及以下',
            self::DEPT_ONLY => '仅本部门',
            self::SELF => '仅本人',
            self::CUSTOM => '自定义部门',
        };
    }
}
