<?php

declare(strict_types=1);

use app\common\exception\ValidationException;
use app\common\module\ModuleRegistry;
use app\module\system\enum\UserStatus;
use app\module\system\table\UserTable;
use app\module\system\validator\ChangePasswordValidator;
use app\module\system\validator\LoginValidator;
use app\module\system\validator\ResetPasswordValidator;
use app\module\system\validator\UserListValidator;
use app\module\system\validator\UserValidator;

test('system module manifest loads cleanly in ModuleRegistry with 23 permissions, 3 commands, and 28 menus while UserTable declares zero static properties', function (): void {
    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 3) . '/app/module');

    $system = $registry->get('system');
    expect($system)->toBeArray()
        ->and($system['layer'])->toBe('core')
        ->and($system['requires'])->toBe([])
        ->and($system['permissions'])->toHaveCount(23)
        ->and($system['commands'])->toHaveCount(3)
        ->and($system['menus'])->toHaveCount(28);

    $ref = new ReflectionClass(UserTable::class);
    expect($ref->getProperties(ReflectionProperty::IS_STATIC))->toBe([])
        ->and(UserTable::DEFAULT_COLUMNS)->not->toContain('password_hash', 'session_version')
        ->and(UserTable::WRITABLE_COLUMNS)->not->toContain('id', 'is_super_admin', 'session_version');
});

test('UserTable normalizes rows with ISO 8601 dates, strict booleans, explicit nulls, and escapes LIKE wildcards', function (): void {
    $normalized = UserTable::normalizeRow([
        'id' => '42',
        'username' => 'alice',
        'password_hash' => 'secret-hash',
        'session_version' => 3,
        'nickname' => 'Alice',
        'email' => null,
        'phone' => null,
        'dept_id' => null,
        'status' => '1',
        'is_super_admin' => '1',
        'remark' => 'ops',
        'last_login_at' => '2026-12-04 09:30:00',
        'last_login_ip' => '127.0.0.1',
        'created_at' => '2026-12-01 08:00:00',
        'updated_at' => '2026-12-04 09:30:00',
    ]);

    expect($normalized)->toBe([
        'id' => 42,
        'username' => 'alice',
        'nickname' => 'Alice',
        'email' => null,
        'phone' => null,
        'dept_id' => null,
        'status' => UserStatus::ENABLED->value,
        'is_super_admin' => true,
        'remark' => 'ops',
        'last_login_at' => '2026-12-04T09:30:00+08:00',
        'last_login_ip' => '127.0.0.1',
        'created_at' => '2026-12-01T08:00:00+08:00',
        'updated_at' => '2026-12-04T09:30:00+08:00',
    ])
        ->and(array_key_exists('password_hash', $normalized))->toBeFalse()
        ->and(array_key_exists('session_version', $normalized))->toBeFalse()
        ->and(UserTable::escapeLike('a%b_c\\d'))->toBe('a\\%b\\_c\\\\d');
});

test('LoginValidator, ChangePasswordValidator, and ResetPasswordValidator enforce field rules and return 422 errors', function (): void {
    expect(LoginValidator::validateInput(['username' => '  Admin_01 ', 'password' => 'Secret123']))
        ->toBe(['username' => 'admin_01', 'password' => 'Secret123']);

    expect(static fn() => LoginValidator::validateInput(['username' => '   ', 'password' => '']))
        ->toThrow(ValidationException::class);

    expect(ChangePasswordValidator::validateInput([
        'current_password' => 'OldPass123',
        'new_password' => 'NewPass123',
        'new_password_confirmation' => 'NewPass123',
    ]))->toBe(['current_password' => 'OldPass123', 'new_password' => 'NewPass123']);

    // 新旧密码相同返 422
    expect(static fn() => ChangePasswordValidator::validateInput([
        'current_password' => 'SamePass123',
        'new_password' => 'SamePass123',
        'new_password_confirmation' => 'SamePass123',
    ]))->toThrow(ValidationException::class);

    // 重置密码校验 new_password + confirmation
    expect(ResetPasswordValidator::validateInput([
        'new_password' => 'ResetPass123',
        'new_password_confirmation' => 'ResetPass123',
    ]))->toBe(['new_password' => 'ResetPass123']);

    expect(static fn() => ResetPasswordValidator::validateInput([
        'new_password' => 'short7',
        'new_password_confirmation' => 'mismatch',
    ]))->toThrow(ValidationException::class);
});

test('UserValidator (create/update scenes) and UserListValidator enforce strict null vs empty string, lowercase username, and pagination bounds', function (): void {
    $created = UserValidator::validateCreate([
        'username' => '  Bob_Admin  ',
        'password' => 'StrongPass99',
        'nickname' => ' Bob ',
        'email' => null,
        'phone' => '+86 138-0000-0000',
        'remark' => 'created',
        'status' => 1,
    ]);
    expect($created)->toBe([
        'username' => 'bob_admin',
        'password' => 'StrongPass99',
        'nickname' => 'Bob',
        'dept_id' => null,
        'role_ids' => [],
        'email' => null,
        'phone' => '+86 138-0000-0000',
        'remark' => 'created',
        'status' => 1,
    ]);

    // email / phone / dept_id 显式传空串 "" 必须拒绝返 422
    try {
        UserValidator::validateCreate([
            'username' => 'bob_2',
            'password' => 'StrongPass99',
            'nickname' => 'Bob',
            'dept_id' => '',
            'email' => '',
            'phone' => '',
            'remark' => str_repeat('x', 256),
        ]);
        $this->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->httpStatus())->toBe(422)
            ->and(array_keys($e->errors() ?? []))->toContain('dept_id', 'email', 'phone', 'remark');
    }

    // update 场景要求 nickname 与 status 必填，区分未传与显式传 null
    $updated = UserValidator::validateUpdate([
        'nickname' => 'Bob New',
        'status' => 0,
        'dept_id' => null,
        'email' => null,
    ]);
    expect($updated['nickname'])->toBe('Bob New')
        ->and($updated['status'])->toBe(0)
        ->and($updated['has_dept_id'])->toBeTrue()
        ->and($updated['dept_id'])->toBeNull()
        ->and($updated['has_email'])->toBeTrue()
        ->and($updated['email'])->toBeNull()
        ->and($updated['has_phone'])->toBeFalse();

    expect(static fn() => UserValidator::validateUpdate(['nickname' => 'Bob']))
        ->toThrow(ValidationException::class);

    // UserListValidator 分页、部门筛选与白名单排序校验
    $list = UserListValidator::validateInput([
        'page' => '2',
        'page_size' => '50',
        'username' => 'AlI%ce',
        'status' => '1',
        'dept_id' => '5',
        'include_children' => '0',
        'sort_by' => 'created_at',
        'sort_dir' => 'ASC',
    ]);
    expect($list)->toBe([
        'page' => 2,
        'page_size' => 50,
        'username' => 'ali%ce',
        'nickname' => null,
        'status' => 1,
        'dept_id' => 5,
        'include_children' => false,
        'role_id' => null,
        'sort_by' => 'created_at',
        'sort_dir' => 'asc',
    ]);

    expect(static fn() => UserListValidator::validateInput(['dept_id' => 0]))
        ->toThrow(ValidationException::class);
    expect(static fn() => UserListValidator::validateInput(['include_children' => 2]))
        ->toThrow(ValidationException::class);
    expect(static fn() => UserListValidator::validateInput(['page_size' => 101]))
        ->toThrow(ValidationException::class);
    expect(static fn() => UserListValidator::validateInput(['sort_by' => 'password_hash']))
        ->toThrow(ValidationException::class);
});
