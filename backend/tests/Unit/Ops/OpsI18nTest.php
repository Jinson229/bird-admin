<?php

declare(strict_types=1);

use app\common\audit\AuditLog;
use app\common\database\BaseTable;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\common\i18n\RequestLocale;
use app\common\i18n\Translator;
use app\common\module\ModuleRegistry;
use app\module\ops\service\LoginLogService;
use app\module\ops\service\OperationLogService;
use app\module\ops\validator\LoginLogListValidator;
use app\module\ops\validator\OperationLogListValidator;
use app\module\system\controller\AuthController;
use app\module\system\controller\DeptController;
use app\module\system\controller\MenuController;
use app\module\system\controller\RoleController;
use app\module\system\controller\UserController;
use app\module\system\service\MenuService;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

beforeEach(function (): void {
    Context::destroy();
    $registry = ModuleRegistry::instance();
    if (!$registry->isBooted()) {
        $registry->loadFromDirectory(dirname(__DIR__, 3) . '/app/module');
    }
    Translator::registerFromRegistry($registry);
});

afterEach(function (): void {
    Context::destroy();
});

test('ops services and validators return localized 404 and 422 messages in zh_CN and en', function (): void {
    $db = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $db);

    $loginLogService = new LoginLogService();
    $opLogService = new OperationLogService();

    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    expect(static fn() => $loginLogService->detail(9999))->toThrow(NotFoundException::class, '登录日志不存在')
        ->and(static fn() => $opLogService->detail(9999))->toThrow(NotFoundException::class, '操作日志不存在');

    RequestLocale::bind(RequestLocale::LOCALE_EN);
    expect(static fn() => $loginLogService->detail(9999))->toThrow(NotFoundException::class, 'Login log not found')
        ->and(static fn() => $opLogService->detail(9999))->toThrow(NotFoundException::class, 'Operation log not found');

    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    try {
        LoginLogListValidator::validateInput(['action' => 'invalid', 'start_time' => '2026-12-10 00:00:00', 'end_time' => '2026-12-01 00:00:00']);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->errors()['action'][0] ?? '')->toBe('动作必须为 login 或 logout。')
            ->and($e->errors()['end_time'][0] ?? '')->toBe('结束时间不能早于开始时间。');
    }

    RequestLocale::bind(RequestLocale::LOCALE_EN);
    try {
        OperationLogListValidator::validateInput(['method' => 'TRACE', 'http_status' => 999]);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->errors()['method'][0] ?? '')->toBe('method must be one of GET, POST, PUT, PATCH, DELETE.')
            ->and($e->errors()['http_status'][0] ?? '')->toBe('http_status must be a valid HTTP status code (100-599).');
    }
});

test('ops built-in menu titles resolve bilingually and all controller AuditLog annotations use stable English keys', function (): void {
    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 3) . '/app/module');
    Translator::registerFromRegistry($registry);

    expect(MenuService::resolveDisplayTitle('ops', '运维管理', RequestLocale::LOCALE_EN, $registry))->toBe('Operations')
        ->and(MenuService::resolveDisplayTitle('ops.login_logs', '登录日志', RequestLocale::LOCALE_EN, $registry))->toBe('Login Logs')
        ->and(MenuService::resolveDisplayTitle('ops.operation_logs', '操作日志', RequestLocale::LOCALE_EN, $registry))->toBe('Operation Logs')
        ->and(MenuService::resolveDisplayTitle('ops.server', '服务监控', RequestLocale::LOCALE_EN, $registry))->toBe('Server Monitor');

    $controllerMethods = [
        [AuthController::class, 'login', 'system.auth.login'],
        [AuthController::class, 'logout', 'system.auth.logout'],
        [AuthController::class, 'changePassword', 'system.auth.change_password'],
        [AuthController::class, 'updateProfile', 'system.auth.update_profile'],
        [AuthController::class, 'revokeSession', 'system.auth.revoke_session'],
        [AuthController::class, 'revokeOtherSessions', 'system.auth.revoke_other_sessions'],
        [UserController::class, 'store', 'system.user.create'],
        [UserController::class, 'update', 'system.user.update'],
        [UserController::class, 'resetPassword', 'system.user.reset_password'],
        [UserController::class, 'kick', 'system.user.kick'],
        [UserController::class, 'destroy', 'system.user.delete'],
        [RoleController::class, 'store', 'system.role.create'],
        [RoleController::class, 'update', 'system.role.update'],
        [RoleController::class, 'destroy', 'system.role.delete'],
        [DeptController::class, 'store', 'system.dept.create'],
        [DeptController::class, 'update', 'system.dept.update'],
        [DeptController::class, 'destroy', 'system.dept.delete'],
        [MenuController::class, 'sync', 'system.menu.sync'],
        [MenuController::class, 'store', 'system.menu.create'],
        [MenuController::class, 'update', 'system.menu.update'],
        [MenuController::class, 'destroy', 'system.menu.delete'],
    ];

    foreach ($controllerMethods as [$class, $method, $expectedKey]) {
        $resolved = AuditLog::resolveFromReflection($class, $method);
        expect($resolved)->not->toBeNull()
            ->and($resolved?->action())->toBe($expectedKey);
    }
});
