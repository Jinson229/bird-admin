<?php

declare(strict_types=1);

namespace Tests\Fixtures\Invalid;

use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use support\Db;

final class RawBuilderWriteViolation
{
    public function bypassWrite(Builder $query, Connection $connection): void
    {
        $query->update(['is_admin' => 1]);
        $query->incrementEach(['is_admin' => 1]);
        $query->decrementEach(['balance' => 1]);
        $query->insertOrIgnoreUsing(['name'], $query);
        $query->updateFrom(['is_admin' => 1]);
        $query->insert(['name' => 'bad']);
        $query->delete();

        $connection->beginTransaction();
        $connection->table('sys_users');

        $localConn = Db::connection();
        $localConn->beginTransaction();
        $localConn->table('sys_users');
    }
}
