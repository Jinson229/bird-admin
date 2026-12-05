<?php

declare(strict_types=1);

use app\module\system\controller\AuthController;
use app\module\system\controller\UserController;
use Webman\Route;

// system 核心模块全部路由显式注册，直接复用 Webman 原生 setParams() 声明鉴权元数据与正则路径参数 {id:[1-9]\d*}。

// 认证与当前会话接口
Route::post('/api/v1/auth/login', [AuthController::class, 'login'])
    ->name('system.auth.login')
    ->setParams(['public' => true]);

Route::post('/api/v1/auth/logout', [AuthController::class, 'logout'])
    ->name('system.auth.logout')
    ->setParams(['auth_only' => true]);

Route::get('/api/v1/auth/me', [AuthController::class, 'me'])
    ->name('system.auth.me')
    ->setParams(['auth_only' => true]);

Route::put('/api/v1/auth/password', [AuthController::class, 'changePassword'])
    ->name('system.auth.password')
    ->setParams(['auth_only' => true]);

// 管理员账号管理接口（路径 ID 由 FastRoute 正则约束为正整数）
Route::get('/api/v1/system/users', [UserController::class, 'index'])
    ->name('system.users.index')
    ->setParams(['permission' => 'system:user:list']);

Route::get('/api/v1/system/users/{id:[1-9]\d*}', [UserController::class, 'show'])
    ->name('system.users.show')
    ->setParams(['permission' => 'system:user:view']);

Route::post('/api/v1/system/users', [UserController::class, 'store'])
    ->name('system.users.store')
    ->setParams(['permission' => 'system:user:create']);

Route::put('/api/v1/system/users/{id:[1-9]\d*}', [UserController::class, 'update'])
    ->name('system.users.update')
    ->setParams(['permission' => 'system:user:update']);

Route::put('/api/v1/system/users/{id:[1-9]\d*}/password', [UserController::class, 'resetPassword'])
    ->name('system.users.reset-password')
    ->setParams(['permission' => 'system:user:reset-password']);

Route::post('/api/v1/system/users/{id:[1-9]\d*}/kick', [UserController::class, 'kick'])
    ->name('system.users.kick')
    ->setParams(['permission' => 'system:user:kick']);

Route::delete('/api/v1/system/users/{id:[1-9]\d*}', [UserController::class, 'destroy'])
    ->name('system.users.destroy')
    ->setParams(['permission' => 'system:user:delete']);
