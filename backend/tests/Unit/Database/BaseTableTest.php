<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\common\exception\ValidationException;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Grammars\MySqlGrammar;
use Illuminate\Database\Query\Processors\MySqlProcessor;
use Webman\Context;

final class FakeMySqlConnection extends Connection
{
    /** @var list<array{type: string, query: string, bindings: array<int|string, mixed>}> */
    public array $log = [];

    /** @var list<array<int, object>> */
    public array $selectQueue = [];

    public int $lastInsertId = 101;

    public int $affectedRows = 1;

    public function __construct(string $name = 'mysql')
    {
        parent::__construct(null, 'test_db', '', ['name' => $name]);
        $this->queryGrammar = new MySqlGrammar($this);
        $this->postProcessor = new MySqlProcessor();
    }

    /**
     * @param array<int|string, mixed> $bindings
     * @param array<int|string, mixed> $fetchUsing
     * @return array<int, object>
     */
    public function select($query, $bindings = [], $useReadPdo = true, array $fetchUsing = []): array
    {
        $this->log[] = ['type' => 'select', 'query' => $query, 'bindings' => $bindings];

        return array_shift($this->selectQueue) ?? [];
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    public function insert($query, $bindings = []): bool
    {
        $this->log[] = ['type' => 'insert', 'query' => $query, 'bindings' => $bindings];

        return true;
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    public function update($query, $bindings = []): int
    {
        $this->log[] = ['type' => 'update', 'query' => $query, 'bindings' => $bindings];

        return $this->affectedRows;
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    public function delete($query, $bindings = []): int
    {
        $this->log[] = ['type' => 'delete', 'query' => $query, 'bindings' => $bindings];

        return $this->affectedRows;
    }

    public function getPdo(): PDO
    {
        throw new LogicException('Fake connection has no PDO');
    }
}

final class FakeMySqlProcessor extends MySqlProcessor
{
    public int $nextId = 88;

    /**
     * @param array<int, mixed> $values
     */
    public function processInsertGetId(Illuminate\Database\Query\Builder $query, $sql, $values, $sequence = null): int
    {
        $query->getConnection()->insert($sql, $values);

        return $this->nextId;
    }
}

final class SampleUserTable extends BaseTable
{
    public const string TABLE = 'sys_users';

    public const string PK = 'id';

    public const string ID = 'id';

    public const string USERNAME = 'username';

    public const string STATUS = 'status';

    public const string CREATED_AT = 'created_at';

    public const array DEFAULT_COLUMNS = [
        self::ID,
        self::USERNAME,
        self::STATUS,
        self::CREATED_AT,
    ];

    public const array WRITABLE_COLUMNS = [
        self::USERNAME,
        self::STATUS,
    ];

    public const array SORTABLE_COLUMNS = [
        self::ID,
        self::CREATED_AT,
    ];
}

beforeEach(function (): void {
    Context::destroy();
    $conn = new FakeMySqlConnection();
    $conn->setPostProcessor(new FakeMySqlProcessor());
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);
});

afterEach(function (): void {
    Context::destroy();
});

test('BaseTable::query() and queryAs() produce isolated fresh builders with explicit DEFAULT_COLUMNS and forbid SELECT *', function (): void {
    $q1 = SampleUserTable::query()->where(SampleUserTable::STATUS, 1);
    $q2 = SampleUserTable::query()->where(SampleUserTable::USERNAME, 'alice');
    $qAlias = SampleUserTable::queryAs('p');
    $qOverride = SampleUserTable::query([SampleUserTable::ID]);

    expect($q1)->not->toBe($q2)
        ->and($q1->toSql())->toContain('select `id`, `username`, `status`, `created_at` from `sys_users`')
        ->and($q1->toSql())->not->toContain('select *')
        ->and($q1->toSql())->toContain('`status` = ?')
        ->and($q1->toSql())->not->toContain('`username` = ?')
        ->and($q2->toSql())->toContain('`username` = ?')
        ->and($q2->toSql())->not->toContain('`status` = ?')
        ->and($qAlias->toSql())->toContain('select `p`.`id`, `p`.`username`, `p`.`status`, `p`.`created_at` from `sys_users` as `p`')
        ->and($qAlias->toSql())->not->toContain('select *')
        ->and($qOverride->toSql())->toBe('select `id` from `sys_users`')
        ->and(SampleUserTable::col(SampleUserTable::ID))->toBe('sys_users.id')
        ->and(SampleUserTable::col(SampleUserTable::ID, 'u'))->toBe('u.id');

    expect(static fn() => SampleUserTable::query(['*']))
        ->toThrow(InvalidArgumentException::class);

    expect(static fn() => SampleUserTable::queryAs('p', ['p.*']))
        ->toThrow(InvalidArgumentException::class);
});

test('BaseTable controlled writes enforce writable whitelist and reject empty conditions', function (): void {
    /** @var FakeMySqlConnection $conn */
    $conn = Context::get(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql');

    $id = SampleUserTable::insertGetId([
        'username' => 'alice',
        'status' => 1,
        'is_super_admin' => 1,
        'id' => 999,
    ]);

    expect($id)->toBe(88)
        ->and($conn->log[0]['query'])->toContain('`username`, `status`')
        ->and($conn->log[0]['query'])->not->toContain('is_super_admin')
        ->and($conn->log[0]['bindings'])->toBe(['alice', 1]);

    SampleUserTable::updateWhere(
        ['id' => 88, 'status' => 1],
        ['status' => 2, 'is_super_admin' => 1]
    );

    expect($conn->log[1]['type'])->toBe('update')
        ->and($conn->log[1]['query'])->toContain('set `status` = ?')
        ->and($conn->log[1]['query'])->not->toContain('is_super_admin')
        ->and($conn->log[1]['bindings'])->toBe([2, 88, 1]);

    expect(static fn() => SampleUserTable::filterWritable(['is_super_admin' => 1]))
        ->toThrow(ValidationException::class);

    expect(static fn() => SampleUserTable::updateWhere([], ['status' => 2]))
        ->toThrow(InvalidArgumentException::class);

    expect(static fn() => SampleUserTable::deleteWhere([]))
        ->toThrow(InvalidArgumentException::class);
});

test('BaseTable::applySort enforces sortable whitelist and appends stable PK tie-breaker', function (): void {
    $qNonPk = SampleUserTable::applySort(SampleUserTable::query(), 'created_at', 'desc');
    expect($qNonPk->toSql())->toContain('order by `created_at` desc, `id` desc');

    $qPk = SampleUserTable::applySort(SampleUserTable::query(), 'id', 'asc');
    expect($qPk->toSql())->toContain('order by `id` asc')
        ->and($qPk->toSql())->not->toContain('order by `id` asc, `id`');

    expect(static fn() => SampleUserTable::applySort(SampleUserTable::query(), 'username; DROP TABLE sys_users', 'desc'))
        ->toThrow(ValidationException::class);

    expect(static fn() => SampleUserTable::applySort(SampleUserTable::query(), 'id', 'sideways'))
        ->toThrow(ValidationException::class);
});

test('BaseTable::paginate enforces 422 bounds, empty list shortcut, associative rows, and stable sort', function (): void {
    /** @var FakeMySqlConnection $conn */
    $conn = Context::get(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql');

    // Empty list returns items: [] and skips second query
    $conn->selectQueue = [
        [(object) ['aggregate' => 0]],
    ];
    $empty = SampleUserTable::paginate(SampleUserTable::query());
    expect($empty)->toBe([
        'items' => [],
        'total' => 0,
        'page' => 1,
        'page_size' => 20,
    ])->and($conn->log)->toHaveCount(1);

    // Populated list returns plain associative arrays and applies stable order
    $conn->log = [];
    $conn->selectQueue = [
        [(object) ['aggregate' => 2]],
        [
            (object) ['id' => 2, 'username' => 'bob', 'status' => 1, 'created_at' => '2026-12-03 10:00:00'],
            (object) ['id' => 1, 'username' => 'alice', 'status' => 1, 'created_at' => '2026-12-03 10:00:00'],
        ],
    ];
    $query = SampleUserTable::applySort(SampleUserTable::query(), 'created_at', 'desc');
    $result = SampleUserTable::paginate($query, 1, 20);

    expect($result['total'])->toBe(2)
        ->and($result['page'])->toBe(1)
        ->and($result['page_size'])->toBe(20)
        ->and($result['items'][0])->toBeArray()
        ->and($result['items'][0]['username'])->toBe('bob')
        ->and($conn->log[1]['query'])->toContain('order by `created_at` desc, `id` desc')
        ->and($conn->log[1]['query'])->not->toContain('select *');

    // Out of bounds / non-integer triggers HTTP 422
    foreach ([[1, 101], [1, 0], [0, 20], ['abc', 20], [1, '10.5']] as [$p, $ps]) {
        try {
            SampleUserTable::paginate(SampleUserTable::query(), $p, $ps);
            $this->fail('Expected ValidationException');
        } catch (ValidationException $e) {
            expect($e->httpStatus())->toBe(422);
        }
    }

    // SELECT * is explicitly forbidden
    expect(static fn() => SampleUserTable::find(1, ['*']))
        ->toThrow(InvalidArgumentException::class);
});
