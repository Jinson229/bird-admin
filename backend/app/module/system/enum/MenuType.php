<?php

declare(strict_types=1);

namespace app\module\system\enum;

/**
 * 动态菜单节点类型枚举：1 目录，2 页面菜单，3 按钮/接口权限项。
 */
enum MenuType: int
{
    case DIRECTORY = 1;
    case MENU = 2;
    case BUTTON = 3;

    public function label(): string
    {
        return match ($this) {
            self::DIRECTORY => '目录',
            self::MENU => '页面菜单',
            self::BUTTON => '按钮',
        };
    }
}
