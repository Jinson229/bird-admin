<?php

declare(strict_types=1);

use app\module\ops\controller\LoginLogController;
use app\module\ops\controller\OperationLogController;
use app\module\ops\controller\ServerMonitorController;
use Webman\Route;

// ops 运维管理模块显式只读路由：审计日志不提供修改或单条删除接口，服务监控受 ops:server:view 保护。
Route::group('/api/v1/ops', function (): void {
    Route::get('/login-logs', [LoginLogController::class, 'index'])
        ->name('ops.login_logs.index')
        ->setParams(['permission' => 'ops:login-log:list']);

    Route::get('/login-logs/{id:[1-9]\d*}', [LoginLogController::class, 'show'])
        ->name('ops.login_logs.show')
        ->setParams(['permission' => 'ops:login-log:view']);

    Route::get('/operation-logs', [OperationLogController::class, 'index'])
        ->name('ops.operation_logs.index')
        ->setParams(['permission' => 'ops:operation-log:list']);

    Route::get('/operation-logs/{id:[1-9]\d*}', [OperationLogController::class, 'show'])
        ->name('ops.operation_logs.show')
        ->setParams(['permission' => 'ops:operation-log:view']);

    Route::get('/server', [ServerMonitorController::class, 'index'])
        ->name('ops.server.index')
        ->setParams(['permission' => 'ops:server:view']);
});
