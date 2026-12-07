<?php

declare(strict_types=1);

use app\common\exception\ValidationException;
use app\module\system\enum\DataScopeType;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\RoleDeptTable;
use app\module\system\table\RoleMenuTable;
use app\module\system\table\RoleTable;
use app\module\system\table\UserRoleTable;
use app\module\system\validator\RoleListValidator;
use app\module\system\validator\RoleValidator;

test('all 5 RBAC Table classes declare zero static properties and enforce strict whitelists', function (): void {
    foreach ([RoleTable::class, UserRoleTable::class, RoleMenuTable::class, RoleDeptTable::class, RbacMetaTable::class] as $cls) {
        $ref = new ReflectionClass($cls);
        expect($ref->getProperties(ReflectionProperty::IS_STATIC))->toBe([]);
    }

    expect(RoleTable::WRITABLE_COLUMNS)->not->toContain('id');

    $normalized = RoleTable::normalizeRow([
        'id' => '5',
        'code' => 'dept_mgr',
        'name' => '部门主管',
        'data_scope' => '2',
        'sort' => '10',
        'status' => '1',
        'remark' => '管理本部门及下级',
        'created_at' => '2026-12-06 09:00:00',
        'updated_at' => '2026-12-06 09:00:00',
    ]);
    expect($normalized['id'])->toBe(5)
        ->and($normalized['data_scope'])->toBe(DataScopeType::DEPT_AND_CHILD->value)
        ->and($normalized['created_at'])->toBe('2026-12-06T09:00:00+08:00');
});

test('RoleListValidator enforces pagination 1..100 bounds, filters, and sortable whitelist', function (): void {
    $valid = RoleListValidator::validateInput([
        'page' => '2',
        'page_size' => '50',
        'code' => '  Dept_Mgr ',
        'name' => ' 主管 ',
        'status' => '1',
        'data_scope' => '5',
        'sort_by' => 'sort',
        'sort_dir' => 'DESC',
    ]);
    expect($valid)->toBe([
        'page' => 2,
        'page_size' => 50,
        'code' => 'dept_mgr',
        'name' => '主管',
        'status' => 1,
        'data_scope' => 5,
        'sort_by' => 'sort',
        'sort_dir' => 'desc',
    ]);

    expect(static fn() => RoleListValidator::validateInput(['page_size' => 101]))->toThrow(ValidationException::class);
    expect(static fn() => RoleListValidator::validateInput(['page' => 0]))->toThrow(ValidationException::class);
    expect(static fn() => RoleListValidator::validateInput(['data_scope' => 6]))->toThrow(ValidationException::class);
    expect(static fn() => RoleListValidator::validateInput(['sort_by' => 'remark']))->toThrow(ValidationException::class);
});

test('RoleValidator enforces immutable code, custom data_scope dept_ids requirement, and 64-bit string ID fidelity', function (): void {
    // 1. 默认创建：data_scope 默认 4 (SELF)，code 自动转小写，64 位字符串 ID 无损解析并去重
    $created = RoleValidator::validateCreate([
        'code' => '  Ops_Viewer ',
        'name' => '运维只读',
        'menu_ids' => ['9007199254740993', '9007199254740993', 2],
    ]);
    expect($created['code'])->toBe('ops_viewer')
        ->and($created['data_scope'])->toBe(DataScopeType::SELF->value)
        ->and($created['menu_ids'])->toBe([2, 9007199254740993])
        ->and($created['dept_ids'])->toBe([]);

    // 2. 自定义数据权限 data_scope=5 必须提供 dept_ids
    expect(static fn() => RoleValidator::validateCreate([
        'code' => 'custom_role',
        'name' => '自定义角色',
        'data_scope' => DataScopeType::CUSTOM->value,
        'dept_ids' => [],
    ]))->toThrow(ValidationException::class);

    $custom = RoleValidator::validateCreate([
        'code' => 'custom_role',
        'name' => '自定义角色',
        'data_scope' => DataScopeType::CUSTOM->value,
        'dept_ids' => ['9007199254740993', '1'],
    ]);
    expect($custom['dept_ids'])->toBe([1, 9007199254740993]);

    // 3. 编辑不可变更已有 code；拒绝布尔或非正整数 ID
    expect(static fn() => RoleValidator::validateUpdate([
        'code' => 'renamed_role',
        'name' => '新名',
        'data_scope' => 4,
        'status' => 1,
    ], 'custom_role'))->toThrow(ValidationException::class);

    expect(static fn() => RoleValidator::validateCreate([
        'code' => 'bad_ids',
        'name' => '非法数组',
        'menu_ids' => [0],
    ]))->toThrow(ValidationException::class);

    expect(static fn() => RoleValidator::validateCreate([
        'code' => 'bad_bool',
        'name' => '布尔数组',
        'menu_ids' => [true],
    ]))->toThrow(ValidationException::class);
});
