<?php

declare(strict_types=1);

namespace PHPStanRules;

/**
 * 数据库访问守卫共享策略清单，供 PHPStan 自定义规则与 Pest AST 架构测试统一引用，避免规则漂移。
 */
final class DatabaseGuardPolicy
{
    public const string BASE_TABLE_CLASS = 'app\\common\\database\\BaseTable';

    public const string TRANSACTION_MANAGER_CLASS = 'app\\common\\database\\TransactionManager';

    /** @var list<string> */
    public const array FORBIDDEN_BUILDER_WRITE_METHODS = [
        'decrement',
        'decrementeach',
        'delete',
        'increment',
        'incrementeach',
        'insert',
        'insertgetid',
        'insertorignore',
        'insertorignorereturning',
        'insertorignoreusing',
        'insertusing',
        'truncate',
        'update',
        'updatefrom',
        'updateorinsert',
        'upsert',
    ];

    /** @var list<string> */
    public const array FORBIDDEN_TRANSACTION_METHODS = [
        'begintransaction',
        'commit',
        'rollback',
        'transaction',
    ];

    /** @var list<string> */
    public const array FORBIDDEN_TABLE_METHODS = [
        'table',
    ];
}
