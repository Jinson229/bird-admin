<?php

declare(strict_types=1);

namespace app\module\system\enum;

/**
 * 管理员账号启用状态枚举，显式替代魔法数字 0 / 1。
 */
enum UserStatus: int
{
    case DISABLED = 0;
    case ENABLED = 1;
}
