<?php

declare(strict_types=1);

use app\common\event\HttpOperationCompletedEvent;
use app\common\module\ModuleRegistry;
use app\module\ops\command\PruneLogsCommand;
use app\module\ops\listener\LoginLogListener;
use app\module\ops\listener\OperationLogListener;
use app\module\system\event\AdminLoggedOutEvent;
use app\module\system\event\AdminLoginFailedEvent;
use app\module\system\event\AdminLoginSucceededEvent;

return [
    'name' => 'ops',
    'layer' => 'core',
    'requires' => ['system'],
    'routes' => __DIR__ . '/routes.php',
    'migrations' => __DIR__ . '/database/migrations',
    'seeds' => __DIR__ . '/database/seeds',
    'lang' => __DIR__ . '/lang',
    'permissions' => [
        'ops:login-log:list',
        'ops:login-log:view',
        'ops:operation-log:list',
        'ops:operation-log:view',
        'ops:server:view',
    ],
    'listeners' => [
        AdminLoginSucceededEvent::class => [
            [LoginLogListener::class, 'onLoginSucceeded'],
        ],
        AdminLoginFailedEvent::class => [
            [LoginLogListener::class, 'onLoginFailed'],
        ],
        AdminLoggedOutEvent::class => [
            [LoginLogListener::class, 'onLoggedOut'],
        ],
        HttpOperationCompletedEvent::class => [
            [OperationLogListener::class, 'onOperationCompleted'],
        ],
    ],
    'commands' => [
        PruneLogsCommand::class,
    ],
    'menus' => [
        [
            'code' => 'ops',
            'parent_code' => null,
            'type' => ModuleRegistry::MENU_TYPE_DIRECTORY,
            'title' => '运维管理',
            'icon' => 'Activity',
            'route_path' => null,
            'permission_code' => null,
            'sort' => 20,
            'visible' => true,
        ],
        // 登录日志及按钮权限
        [
            'code' => 'ops.login_logs',
            'parent_code' => 'ops',
            'type' => ModuleRegistry::MENU_TYPE_MENU,
            'title' => '登录日志',
            'icon' => 'KeyRound',
            'route_path' => '/ops/login-logs',
            'permission_code' => 'ops:login-log:list',
            'sort' => 10,
            'visible' => true,
        ],
        [
            'code' => 'ops.login_logs.list',
            'parent_code' => 'ops.login_logs',
            'type' => ModuleRegistry::MENU_TYPE_BUTTON,
            'title' => '查询登录日志',
            'permission_code' => 'ops:login-log:list',
            'sort' => 10,
        ],
        [
            'code' => 'ops.login_logs.view',
            'parent_code' => 'ops.login_logs',
            'type' => ModuleRegistry::MENU_TYPE_BUTTON,
            'title' => '查看登录日志详情',
            'permission_code' => 'ops:login-log:view',
            'sort' => 20,
        ],
        // 操作日志及按钮权限
        [
            'code' => 'ops.operation_logs',
            'parent_code' => 'ops',
            'type' => ModuleRegistry::MENU_TYPE_MENU,
            'title' => '操作日志',
            'icon' => 'ClipboardList',
            'route_path' => '/ops/operation-logs',
            'permission_code' => 'ops:operation-log:list',
            'sort' => 20,
            'visible' => true,
        ],
        [
            'code' => 'ops.operation_logs.list',
            'parent_code' => 'ops.operation_logs',
            'type' => ModuleRegistry::MENU_TYPE_BUTTON,
            'title' => '查询操作日志',
            'permission_code' => 'ops:operation-log:list',
            'sort' => 10,
        ],
        [
            'code' => 'ops.operation_logs.view',
            'parent_code' => 'ops.operation_logs',
            'type' => ModuleRegistry::MENU_TYPE_BUTTON,
            'title' => '查看操作日志详情',
            'permission_code' => 'ops:operation-log:view',
            'sort' => 20,
        ],
        // 服务监控及按钮权限
        [
            'code' => 'ops.server',
            'parent_code' => 'ops',
            'type' => ModuleRegistry::MENU_TYPE_MENU,
            'title' => '服务监控',
            'icon' => 'Database',
            'route_path' => '/ops/server',
            'permission_code' => 'ops:server:view',
            'sort' => 30,
            'visible' => true,
        ],
        [
            'code' => 'ops.server.view',
            'parent_code' => 'ops.server',
            'type' => ModuleRegistry::MENU_TYPE_BUTTON,
            'title' => '查看服务运行状态',
            'permission_code' => 'ops:server:view',
            'sort' => 10,
        ],
    ],
];
