<?php

declare(strict_types=1);

use app\common\database\AfterCommitFailureHandlerInterface;
use app\common\database\BaseTable;
use app\common\database\TransactionManager;
use app\common\http\RequestId;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Grammars\MySqlGrammar;
use Illuminate\Database\Query\Processors\MySqlProcessor;
use Webman\Context;

final class FakeTransactionalPdo extends PDO
{
    public bool $active = false;

    /** @var list<string> */
    public array $commands = [];

    public function __construct() {}

    public function beginTransaction(): bool
    {
        $this->active = true;
        $this->commands[] = 'BEGIN';

        return true;
    }

    public function commit(): bool
    {
        $this->active = false;
        $this->commands[] = 'COMMIT';

        return true;
    }

    public function rollBack(): bool
    {
        $this->active = false;
        $this->commands[] = 'ROLLBACK';

        return true;
    }

    public function inTransaction(): bool
    {
        return $this->active;
    }

    public function exec(string $statement): int|false
    {
        $this->commands[] = $statement;

        return 0;
    }
}

function makeTransactionalConnection(string $name = 'mysql'): Connection
{
    $pdo = new FakeTransactionalPdo();
    $conn = new Connection($pdo, 'test_db', '', ['name' => $name]);
    $conn->setQueryGrammar(new MySqlGrammar($conn));
    $conn->setPostProcessor(new MySqlProcessor());

    return $conn;
}

beforeEach(function (): void {
    Context::destroy();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', makeTransactionalConnection('mysql'));
});

afterEach(function (): void {
    Context::destroy();
});

test('TransactionManager executes afterCommit hooks in FIFO on commit and drops them on rollback', function (): void {
    $executed = [];

    TransactionManager::run(static function () use (&$executed): void {
        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'hook-1';
        }, 'hook-1');
        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'hook-2';
        }, 'hook-2');

        expect($executed)->toBe([]);
    });

    expect($executed)->toBe(['hook-1', 'hook-2'])
        ->and(TransactionManager::manager()->pendingCount('mysql'))->toBe(0);

    $rolledBack = [];
    expect(static function () use (&$rolledBack): void {
        TransactionManager::run(static function () use (&$rolledBack): void {
            TransactionManager::afterCommit(static function () use (&$rolledBack): void {
                $rolledBack[] = 'never';
            }, 'never');

            throw new RuntimeException('abort tx');
        });
    })->toThrow(RuntimeException::class);

    expect($rolledBack)->toBe([])
        ->and(TransactionManager::manager()->pendingCount('mysql'))->toBe(0);
});

test('mixed nesting between Connection::transaction() and TransactionManager::run() triggers only on outermost commit', function (): void {
    $conn = TransactionManager::resolveConnection('mysql');
    $executed = [];

    // Direction 1: outer raw Connection::transaction() -> inner TransactionManager::run()
    $conn->transaction(static function () use (&$executed): void {
        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'outer';
        }, 'outer');

        TransactionManager::run(static function () use (&$executed): void {
            TransactionManager::afterCommit(static function () use (&$executed): void {
                $executed[] = 'inner';
            }, 'inner');
        });

        // Inner committed savepoint, outer NOT yet committed -> nothing executed yet!
        expect($executed)->toBe([]);
    });

    expect($executed)->toBe(['outer', 'inner']);

    // Direction 2: outer TransactionManager::run() -> inner Connection::transaction() -> outer rollback drops all
    $aborted = [];
    expect(static function () use ($conn, &$aborted): void {
        TransactionManager::run(static function () use ($conn, &$aborted): void {
            $conn->transaction(static function () use (&$aborted): void {
                TransactionManager::afterCommit(static function () use (&$aborted): void {
                    $aborted[] = 'inner-should-drop';
                }, 'inner-drop');
            });

            expect($aborted)->toBe([]);

            throw new RuntimeException('outer fails');
        });
    })->toThrow(RuntimeException::class);

    expect($aborted)->toBe([]);
});

test('inner savepoint rollback caught by outer drops only inner and inner-child callbacks', function (): void {
    $executed = [];

    TransactionManager::run(static function () use (&$executed): void {
        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'outer-A';
        }, 'outer-A');

        try {
            TransactionManager::run(static function () use (&$executed): void {
                TransactionManager::afterCommit(static function () use (&$executed): void {
                    $executed[] = 'inner-B';
                }, 'inner-B');

                TransactionManager::run(static function () use (&$executed): void {
                    TransactionManager::afterCommit(static function () use (&$executed): void {
                        $executed[] = 'grandchild-C';
                    }, 'grandchild-C');
                });

                throw new RuntimeException('inner savepoint fails');
            });
        } catch (RuntimeException) {
            // Outer catches inner rollback and continues to commit
        }

        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'outer-D';
        }, 'outer-D');
    });

    expect($executed)->toBe(['outer-A', 'outer-D']);
});

test('callbacks are isolated across connections and consecutive requests on the same pooled connection', function (): void {
    $pooledMysql = TransactionManager::resolveConnection('mysql');
    $secondary = makeTransactionalConnection('secondary');
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'secondary', $secondary);

    $executed = [];
    TransactionManager::run(static function () use (&$executed): void {
        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'mysql-hook';
        }, 'mysql-hook', 'mysql');

        TransactionManager::run(static function () use (&$executed): void {
            TransactionManager::afterCommit(static function () use (&$executed): void {
                $executed[] = 'secondary-hook';
            }, 'secondary-hook', 'secondary');
        }, 'secondary');

        // Secondary committed independently while mysql is still open
        expect($executed)->toBe(['secondary-hook']);
    }, 'mysql');

    expect($executed)->toBe(['secondary-hook', 'mysql-hook']);

    // Simulate leaked state in Request 1 followed by Context::destroy() -> Request 2 on SAME pooled connection
    $leaked = [];
    $pooledMysql->beginTransaction();
    TransactionManager::afterCommit(static function () use (&$leaked): void {
        $leaked[] = 'req1-leaked';
    }, 'req1-leaked');
    $pooledMysql->rollBack();

    // End Request 1
    Context::destroy();

    // Start Request 2 reusing same pooled Connection instance
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $pooledMysql);
    $req2Executed = [];
    TransactionManager::run(static function () use (&$req2Executed): void {
        TransactionManager::afterCommit(static function () use (&$req2Executed): void {
            $req2Executed[] = 'req2-clean';
        }, 'req2-clean');
    });

    expect($leaked)->toBe([])
        ->and($req2Executed)->toBe(['req2-clean']);
});

test('failing afterCommit callback is isolated, retries as configured, invokes failure handler with X-Request-Id, and does not block subsequent hooks', function (): void {
    RequestId::set('req-aftercommit-fail-01');

    $recordedFailures = [];
    $fakeHandler = new class ($recordedFailures) implements AfterCommitFailureHandlerInterface {
        /** @var list<array{conn: string, hook: string, msg: string, request_id: ?string}> */
        public array $failures;

        /**
         * @param list<array{conn: string, hook: string, msg: string, request_id: ?string}> $failures
         */
        public function __construct(array &$failures)
        {
            $this->failures = &$failures;
        }

        public function handle(string $connectionName, string $hookName, Throwable $exception, ?string $requestId): void
        {
            $this->failures[] = [
                'conn' => $connectionName,
                'hook' => $hookName,
                'msg' => $exception->getMessage(),
                'request_id' => $requestId,
            ];
        }
    };

    TransactionManager::manager()->setFailureHandler($fakeHandler);

    $attempts = 0;
    $executed = [];

    TransactionManager::run(static function () use (&$attempts, &$executed): void {
        TransactionManager::afterCommit(static function () use (&$attempts): void {
            $attempts++;

            throw new RuntimeException('SMTP timeout');
        }, 'send-email', 'mysql', 1);

        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'hook-B-still-runs';
        }, 'hook-B');
    });

    expect($attempts)->toBe(2)
        ->and($executed)->toBe(['hook-B-still-runs'])
        ->and($recordedFailures)->toBe([
            [
                'conn' => 'mysql',
                'hook' => 'send-email',
                'msg' => 'SMTP timeout',
                'request_id' => 'req-aftercommit-fail-01',
            ],
        ]);
});

test('throwing failure handler itself is isolated so committed tx does not leak exception and remaining hooks still run', function (): void {
    $conn = TransactionManager::resolveConnection('mysql');
    $throwingHandler = new class implements AfterCommitFailureHandlerInterface {
        public function handle(string $connectionName, string $hookName, Throwable $exception, ?string $requestId): void
        {
            throw new RuntimeException('Compensation sink unavailable');
        }
    };

    TransactionManager::manager()->setFailureHandler($throwingHandler);

    $executed = [];
    TransactionManager::run(static function () use (&$executed): void {
        TransactionManager::afterCommit(static function (): void {
            throw new RuntimeException('Hook A failed');
        }, 'hook-A');

        TransactionManager::afterCommit(static function () use (&$executed): void {
            $executed[] = 'hook-B-ran-despite-handler-crash';
        }, 'hook-B');
    });

    /** @var FakeTransactionalPdo $pdo */
    $pdo = $conn->getPdo();
    expect($pdo->commands)->toBe(['BEGIN', 'COMMIT'])
        ->and($executed)->toBe(['hook-B-ran-despite-handler-crash'])
        ->and(TransactionManager::manager()->pendingCount('mysql'))->toBe(0);
});
