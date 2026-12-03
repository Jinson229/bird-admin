<?php

declare(strict_types=1);

namespace PHPStanRules;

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
