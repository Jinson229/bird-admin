<?php

declare(strict_types=1);

use app\common\audit\AuditLog;
use app\common\event\HttpOperationCompletedEvent;

#[AuditLog('类级默认禁用', enabled: false)]
final class AuditClassDisabledController
{
    public function inherited(): void {}

    #[AuditLog('方法级覆盖开启', enabled: true, recordQuery: false, recordBody: false, redactFields: ['otp_code'])]
    public function overridden(): void {}
}

final class AuditPlainController
{
    public function noAttr(): void {}

    #[AuditLog('导出报表')]
    public function export(): void {}
}

test('AuditLog::resolveFromReflection follows method-level > class-level > null precedence', function (): void {
    $inherited = AuditLog::resolveFromReflection(AuditClassDisabledController::class, 'inherited');
    expect($inherited)->toBeInstanceOf(AuditLog::class)
        ->and($inherited?->isEnabled())->toBeFalse()
        ->and($inherited?->action())->toBe('类级默认禁用');

    $overridden = AuditLog::resolveFromReflection(AuditClassDisabledController::class, 'overridden');
    expect($overridden)->toBeInstanceOf(AuditLog::class)
        ->and($overridden?->isEnabled())->toBeTrue()
        ->and($overridden?->action())->toBe('方法级覆盖开启')
        ->and($overridden?->shouldRecordQuery())->toBeFalse()
        ->and($overridden?->shouldRecordBody())->toBeFalse()
        ->and($overridden?->redactFields())->toBe(['otp_code']);

    expect(AuditLog::resolveFromReflection(AuditPlainController::class, 'noAttr'))->toBeNull();
    expect(AuditLog::resolveFromReflection(AuditPlainController::class, 'export')?->action())->toBe('导出报表');
});

test('HttpOperationCompletedEvent preserves full strongly-typed payload contract', function (): void {
    $event = new HttpOperationCompletedEvent(
        10,
        'admin',
        'POST',
        '/api/v1/system/users',
        'system.users.store',
        'system:user:create',
        '新建管理员',
        null,
        '{"username":"bob","password":"***"}',
        200,
        0,
        '',
        15,
        '127.0.0.1',
        'Pest/1.0',
        'req-123',
        '2026-12-07 10:00:00'
    );

    expect($event->userId())->toBe(10)
        ->and($event->username())->toBe('admin')
        ->and($event->method())->toBe('POST')
        ->and($event->path())->toBe('/api/v1/system/users')
        ->and($event->routeName())->toBe('system.users.store')
        ->and($event->permissionCode())->toBe('system:user:create')
        ->and($event->actionLabel())->toBe('新建管理员')
        ->and($event->requestBody())->toBe('{"username":"bob","password":"***"}')
        ->and($event->httpStatus())->toBe(200)
        ->and($event->durationMs())->toBe(15)
        ->and($event->createdAt())->toBe('2026-12-07 10:00:00');
});
