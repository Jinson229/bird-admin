<?php

declare(strict_types=1);

namespace app\common\database;

use Illuminate\Database\Connection;
use support\Container;
use support\Db;
use Webman\Context;

final class TransactionManager
{
    public const string CONTEXT_KEY = 'bird.tx.manager';

    /**
     * @template TReturn
     * @param callable(Connection): TReturn $callback
     * @return TReturn
     */
    public static function run(
        callable $callback,
        ?string $connectionName = null,
        int $attempts = 1,
    ): mixed {
        $connection = self::resolveConnection($connectionName);
        self::manager()->attach($connection);

        return $connection->transaction(
            static function (Connection $conn) use ($callback): mixed {
                return $callback($conn);
            },
            $attempts
        );
    }

    public static function afterCommit(
        callable $hook,
        string $hookName = 'anonymous',
        ?string $connectionName = null,
        int $retries = 0,
    ): void {
        $connection = self::resolveConnection($connectionName);
        self::manager()->registerAfterCommit($connection, $hook, $hookName, $retries);
    }

    public static function manager(): RequestTransactionManager
    {
        $existing = Context::get(self::CONTEXT_KEY);
        if ($existing instanceof RequestTransactionManager) {
            return $existing;
        }

        $failureHandler = self::resolveFailureHandler();
        $manager = new RequestTransactionManager($failureHandler);
        Context::set(self::CONTEXT_KEY, $manager);
        Context::onDestroy(static function () use ($manager): void {
            $manager->detachAll();
        });

        return $manager;
    }

    public static function resolveConnection(?string $connectionName = null): Connection
    {
        $name = $connectionName ?? BaseTable::CONNECTION;
        $override = Context::get(BaseTable::CONNECTION_OVERRIDE_PREFIX . $name);
        if ($override instanceof Connection) {
            return $override;
        }

        /** @var Connection $connection */
        $connection = Db::connection($name);

        return $connection;
    }

    private static function resolveFailureHandler(): AfterCommitFailureHandlerInterface
    {
        if (Container::has(AfterCommitFailureHandlerInterface::class)) {
            $resolved = Container::get(AfterCommitFailureHandlerInterface::class);
            if ($resolved instanceof AfterCommitFailureHandlerInterface) {
                return $resolved;
            }
        }

        return new LoggingAfterCommitFailureHandler();
    }
}
