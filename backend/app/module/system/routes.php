<?php

declare(strict_types=1);

use app\module\system\controller\AuthController;
use app\module\system\controller\DeptController;
use app\module\system\controller\MenuController;
use app\module\system\controller\RoleController;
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

Route::get('/api/v1/auth/profile', [AuthController::class, 'profile'])
    ->name('system.auth.profile.show')
    ->setParams(['auth_only' => true]);

Route::put('/api/v1/auth/profile', [AuthController::class, 'updateProfile'])
    ->name('system.auth.profile.update')
    ->setParams(['auth_only' => true]);

Route::get('/api/v1/auth/sessions', [AuthController::class, 'sessions'])
    ->name('system.auth.sessions.index')
    ->setParams(['auth_only' => true]);

Route::post('/api/v1/auth/sessions/revoke-others', [AuthController::class, 'revokeOtherSessions'])
    ->name('system.auth.sessions.revoke-others')
    ->setParams(['auth_only' => true]);

Route::delete('/api/v1/auth/sessions/{sessionId:[0-9a-f]{32}}', [AuthController::class, 'revokeSession'])
    ->name('system.auth.sessions.revoke')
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

// 组织架构部门树管理接口（非分页树与下拉选项；静态路径 options 注册于参数路径之前）
Route::get('/api/v1/system/depts/options', [DeptController::class, 'options'])
    ->name('system.depts.options')
    ->setParams(['auth_only' => true]);

Route::get('/api/v1/system/depts', [DeptController::class, 'index'])
    ->name('system.depts.index')
    ->setParams(['permission' => 'system:dept:list']);

Route::get('/api/v1/system/depts/{id:[1-9]\d*}', [DeptController::class, 'show'])
    ->name('system.depts.show')
    ->setParams(['permission' => 'system:dept:view']);

Route::post('/api/v1/system/depts', [DeptController::class, 'store'])
    ->name('system.depts.store')
    ->setParams(['permission' => 'system:dept:create']);

Route::put('/api/v1/system/depts/{id:[1-9]\d*}', [DeptController::class, 'update'])
    ->name('system.depts.update')
    ->setParams(['permission' => 'system:dept:update']);

Route::delete('/api/v1/system/depts/{id:[1-9]\d*}', [DeptController::class, 'destroy'])
    ->name('system.depts.destroy')
    ->setParams(['permission' => 'system:dept:delete']);

// 动态菜单与权限节点管理接口（非分页树、已注册权限码下拉选项与后台一键同步入口）
Route::get('/api/v1/system/menus/permission-options', [MenuController::class, 'permissionOptions'])
    ->name('system.menus.permission-options')
    ->setParams(['permission' => 'system:menu:list']);

Route::post('/api/v1/system/menus/sync', [MenuController::class, 'sync'])
    ->name('system.menus.sync')
    ->setParams(['permission' => 'system:menu:sync']);

Route::get('/api/v1/system/menus', [MenuController::class, 'index'])
    ->name('system.menus.index')
    ->setParams(['permission' => 'system:menu:list']);

Route::get('/api/v1/system/menus/{id:[1-9]\d*}', [MenuController::class, 'show'])
    ->name('system.menus.show')
    ->setParams(['permission' => 'system:menu:view']);

Route::post('/api/v1/system/menus', [MenuController::class, 'store'])
    ->name('system.menus.store')
    ->setParams(['permission' => 'system:menu:create']);

Route::put('/api/v1/system/menus/{id:[1-9]\d*}', [MenuController::class, 'update'])
    ->name('system.menus.update')
    ->setParams(['permission' => 'system:menu:update']);

Route::delete('/api/v1/system/menus/{id:[1-9]\d*}', [MenuController::class, 'destroy'])
    ->name('system.menus.destroy')
    ->setParams(['permission' => 'system:menu:delete']);

// 角色与 5 档数据权限管理接口（静态 options 仅需认证注册于参数路径之前）
Route::get('/api/v1/system/roles/options', [RoleController::class, 'options'])
    ->name('system.roles.options')
    ->setParams(['auth_only' => true]);

Route::get('/api/v1/system/roles/grant-options', [RoleController::class, 'grantOptions'])
    ->name('system.roles.grant-options')
    ->setParams(['auth_only' => true]);

Route::get('/api/v1/system/roles', [RoleController::class, 'index'])
    ->name('system.roles.index')
    ->setParams(['permission' => 'system:role:list']);

Route::get('/api/v1/system/roles/{id:[1-9]\d*}', [RoleController::class, 'show'])
    ->name('system.roles.show')
    ->setParams(['permission' => 'system:role:view']);

Route::post('/api/v1/system/roles', [RoleController::class, 'store'])
    ->name('system.roles.store')
    ->setParams(['permission' => 'system:role:create']);

Route::put('/api/v1/system/roles/{id:[1-9]\d*}', [RoleController::class, 'update'])
    ->name('system.roles.update')
    ->setParams(['permission' => 'system:role:update']);

Route::delete('/api/v1/system/roles/{id:[1-9]\d*}', [RoleController::class, 'destroy'])
    ->name('system.roles.destroy')
    ->setParams(['permission' => 'system:role:delete']);
