<?php

declare(strict_types=1);

use app\module\system\command\InitAdminCommand;

/**
 * system 核心模块清单：承担管理员认证会话与账号管理，为后续部门/角色/菜单及 ops 运维模块提供底座。
 */
return [
    'name' => 'system',
    'layer' => 'core',
    'requires' => [],
    'routes' => __DIR__ . '/routes.php',
    'permissions' => [
        'system:user:list',
        'system:user:view',
        'system:user:create',
        'system:user:update',
        'system:user:reset-password',
        'system:user:kick',
        'system:user:delete',
    ],
    'listeners' => [],
    'commands' => [
        InitAdminCommand::class,
    ],
];
