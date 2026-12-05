<?php

declare(strict_types=1);

use app\common\config\Env;
use app\common\database\BaseTable;
use app\common\database\TransactionManager;
use app\common\event\EventBus;
use Illuminate\Database\Connection;
use Illuminate\Database\MySqlConnection;
use Illuminate\Database\Query\Grammars\MySqlGrammar;
use Illuminate\Database\Query\Processors\MySqlProcessor;
use Phinx\Config\Config as PhinxConfig;
use Phinx\Migration\Manager as PhinxManager;
use Symfony\Component\Console\Input\StringInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Webman\Context;

final class IntegrationProbeTable extends BaseTable
{
    public const string TABLE = '_bird_infra_integration_probe';

    public const string PK = 'id';

    public const string ID = 'id';

    public const string CODE = 'code';

    public const string TITLE = 'title';

    public const string STATUS = 'status';

    public const string IS_ADMIN = 'is_admin';

    public const string CREATED_AT = 'created_at';

    public const array DEFAULT_COLUMNS = [
        self::ID,
        self::CODE,
        self::TITLE,
        self::STATUS,
        self::IS_ADMIN,
        self::CREATED_AT,
    ];

    public const array WRITABLE_COLUMNS = [
        self::CODE,
        self::TITLE,
        self::STATUS,
        self::CREATED_AT,
    ];

    public const array SORTABLE_COLUMNS = [
        self::ID,
        self::CREATED_AT,
    ];
}

final class ProbeCreatedEvent
{
    public int $rowId;

    public function __construct(int $rowId)
    {
        $this->rowId = $rowId;
    }
}

final class AbortProbeCreationListener
{
    public function handle(ProbeCreatedEvent $event): void
    {
        throw new RuntimeException('Aborting insert for row ' . $event->rowId);
    }
}

function createRealMySqlConnection(): ?Connection
{
    Env::load(dirname(__DIR__, 2));
    if (!Env::bool('TEST_DB_ENABLED', false)) {
        return null;
    }

    $host = Env::string('TEST_DB_HOST', Env::string('DB_HOST', '127.0.0.1'));
    $port = Env::int('TEST_DB_PORT', Env::int('DB_PORT', 3306));
    $database = Env::string('TEST_DB_DATABASE', 'bird_admin_test');
    $username = Env::string('TEST_DB_USERNAME', Env::string('DB_USERNAME', 'root'));
    $password = Env::get('TEST_DB_PASSWORD', Env::get('DB_PASSWORD', '') ?? '') ?? '';

    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $database);
    $pdo = new PDO($dsn, $username, $password, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);

    $connection = new MySqlConnection($pdo, $database, '', ['name' => 'mysql']);
    $connection->setQueryGrammar(new MySqlGrammar($connection));
    $connection->setPostProcessor(new MySqlProcessor());

    return $connection;
}

beforeEach(function (): void {
    Context::destroy();
    $connection = createRealMySqlConnection();
    if ($connection === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 and TEST_DB_* env vars to execute real MySQL integration tests.');
    }

    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $connection);
    $connection->statement('DROP TABLE IF EXISTS `' . IntegrationProbeTable::TABLE . '`');
    $connection->statement(sprintf(
        'CREATE TABLE `%s` (
            `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            `code` VARCHAR(64) NOT NULL,
            `title` VARCHAR(128) NOT NULL,
            `status` TINYINT NOT NULL DEFAULT 1,
            `is_admin` TINYINT NOT NULL DEFAULT 0,
            `created_at` DATETIME NOT NULL,
            UNIQUE KEY `uk_probe_code` (`code`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
        IntegrationProbeTable::TABLE
    ));
});

afterEach(function (): void {
    $connection = Context::get(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql');
    if ($connection instanceof Connection) {
        $connection->statement('DROP TABLE IF EXISTS `' . IntegrationProbeTable::TABLE . '`');
    }
    Context::destroy();
});

test('Phinx executes real migrate up and rollback against testing MySQL database', function (): void {
    /** @var Connection $connection */
    $connection = Context::get(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql');
    $connection->statement('DROP TABLE IF EXISTS `_bird_phinx_smoke_probe`');
    $connection->statement('DROP TABLE IF EXISTS `_bird_phinx_smoke_log`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['paths']['migrations'] = dirname(__DIR__) . '/Fixtures/Migrations';
    $configArray['environments']['default_migration_table'] = '_bird_phinx_smoke_log';

    $phinxConfig = new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php');
    $output = new BufferedOutput();
    $manager = new PhinxManager($phinxConfig, new StringInput(''), $output);

    try {
        $manager->migrate('testing');
        $existsAfterMigrate = $connection->select("SHOW TABLES LIKE '_bird_phinx_smoke_probe'");
        expect($existsAfterMigrate)->not->toBeEmpty();

        $manager->rollback('testing', 0);
        $existsAfterRollback = $connection->select("SHOW TABLES LIKE '_bird_phinx_smoke_probe'");
        expect($existsAfterRollback)->toBeEmpty();
    } finally {
        $connection->statement('DROP TABLE IF EXISTS `_bird_phinx_smoke_probe`');
        $connection->statement('DROP TABLE IF EXISTS `_bird_phinx_smoke_log`');
    }
})->group('integration');

test('BaseTable executes real MySQL pagination, associative arrays, writable whitelist, unique index, and stable sort', function (): void {
    $sameTimestamp = '2026-12-03 12:00:00';
    $id1 = IntegrationProbeTable::insertGetId([
        'code' => 'P-001',
        'title' => 'First',
        'status' => 1,
        'is_admin' => 1, // non-writable, must be stripped
        'created_at' => $sameTimestamp,
    ]);
    $id2 = IntegrationProbeTable::insertGetId([
        'code' => 'P-002',
        'title' => 'Second',
        'status' => 1,
        'created_at' => $sameTimestamp,
    ]);
    $id3 = IntegrationProbeTable::insertGetId([
        'code' => 'P-003',
        'title' => 'Third',
        'status' => 1,
        'created_at' => $sameTimestamp,
    ]);

    // Verify writable whitelist prevented is_admin tampering
    $row1 = IntegrationProbeTable::find($id1);
    expect($row1)->toBeArray()
        ->and((int) ($row1['is_admin'] ?? -1))->toBe(0);

    // Verify updateWhere strips non-writable columns
    $affected = IntegrationProbeTable::updateWhere(
        ['id' => $id1, 'status' => 1],
        ['title' => 'First Updated', 'is_admin' => 1]
    );
    $updatedRow1 = IntegrationProbeTable::find($id1);
    expect($affected)->toBe(1)
        ->and($updatedRow1['title'] ?? null)->toBe('First Updated')
        ->and((int) ($updatedRow1['is_admin'] ?? -1))->toBe(0);

    // Verify unique index rejects duplicate code
    expect(static fn() => IntegrationProbeTable::insertGetId([
        'code' => 'P-001',
        'title' => 'Dup',
        'status' => 1,
        'created_at' => $sameTimestamp,
    ]))->toThrow(\Illuminate\Database\QueryException::class);

    // Verify stable pagination across identical created_at timestamps (DESC -> id3, id2 on page 1; id1 on page 2)
    $q1 = IntegrationProbeTable::applySort(IntegrationProbeTable::query(), 'created_at', 'desc');
    $page1 = IntegrationProbeTable::paginate($q1, 1, 2);

    $q2 = IntegrationProbeTable::applySort(IntegrationProbeTable::query(), 'created_at', 'desc');
    $page2 = IntegrationProbeTable::paginate($q2, 2, 2);

    expect($page1['total'])->toBe(3)
        ->and($page1['items'])->toHaveCount(2)
        ->and($page1['items'][0])->toBeArray()
        ->and((int) $page1['items'][0]['id'])->toBe($id3)
        ->and((int) $page1['items'][1]['id'])->toBe($id2)
        ->and($page2['items'])->toHaveCount(1)
        ->and((int) $page2['items'][0]['id'])->toBe($id1);
})->group('integration');

test('real MySQL verifies EventBus exception rollback, mixed nesting, savepoint partial rollback, and afterCommit execution', function (): void {
    $bus = new EventBus(8, static fn(string $class): object => new $class());
    $bus->boot([
        ProbeCreatedEvent::class => [
            [AbortProbeCreationListener::class, 'handle'],
        ],
    ]);

    // 1. EventBus listener exception rolls back real MySQL insert and discards afterCommit
    $abortedHookRan = false;
    expect(static function () use ($bus, &$abortedHookRan): void {
        TransactionManager::run(static function () use ($bus, &$abortedHookRan): void {
            $id = IntegrationProbeTable::insertGetId([
                'code' => 'ROLLBACK-01',
                'title' => 'Should Rollback',
                'status' => 1,
                'created_at' => '2026-12-03 12:00:00',
            ]);

            TransactionManager::afterCommit(static function () use (&$abortedHookRan): void {
                $abortedHookRan = true;
            }, 'never-runs');

            $bus->dispatch(new ProbeCreatedEvent($id));
        });
    })->toThrow(RuntimeException::class, 'Aborting insert');

    expect($abortedHookRan)->toBeFalse()
        ->and(IntegrationProbeTable::query()->where('code', 'ROLLBACK-01')->exists())->toBeFalse();

    // 2. Mixed nesting + inner savepoint partial rollback caught by outer
    $conn = TransactionManager::resolveConnection('mysql');
    $executedHooks = [];

    $conn->transaction(static function () use (&$executedHooks): void {
        IntegrationProbeTable::insertGetId([
            'code' => 'OUTER-COMMIT',
            'title' => 'Outer Survives',
            'status' => 1,
            'created_at' => '2026-12-03 12:00:00',
        ]);

        TransactionManager::afterCommit(static function () use (&$executedHooks): void {
            $executedHooks[] = 'outer-hook';
        }, 'outer-hook');

        try {
            TransactionManager::run(static function () use (&$executedHooks): void {
                IntegrationProbeTable::insertGetId([
                    'code' => 'INNER-ROLLBACK',
                    'title' => 'Inner Rolls Back',
                    'status' => 1,
                    'created_at' => '2026-12-03 12:00:00',
                ]);

                TransactionManager::afterCommit(static function () use (&$executedHooks): void {
                    $executedHooks[] = 'inner-hook';
                }, 'inner-hook');

                throw new RuntimeException('savepoint abort');
            });
        } catch (RuntimeException) {
            // Outer catches savepoint failure
        }

        expect($executedHooks)->toBe([]);
    });

    expect($executedHooks)->toBe(['outer-hook'])
        ->and(IntegrationProbeTable::query()->where('code', 'OUTER-COMMIT')->exists())->toBeTrue()
        ->and(IntegrationProbeTable::query()->where('code', 'INNER-ROLLBACK')->exists())->toBeFalse();
})->group('integration');
