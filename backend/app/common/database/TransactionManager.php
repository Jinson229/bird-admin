<?php

declare(strict_types=1);

namespace app\common\database;

use Illuminate\Database\Connection;
use support\Container;
use support\Db;
use Webman\Context;

/**
 * 统一数据库事务与提交后外部副作用（after-commit）调度入口。
 * 将 RequestTransactionManager 绑定到当前请求上下文并在请求销毁时自动解绑，防止常驻进程连接状态串用。
 */
final class TransactionManager
{
    public const string CONTEXT_KEY = 'bird.tx.manager';

    /**
     * 在当前连接上执行事务闭包并挂载请求级事务管理器，确保异常自动回滚且提交后回调按层级语义触发。
     *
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

    /**
     * 注册不可回滚外部副作用（邮件、推送、HTTP 等）；处于事务中则延后至最外层真实提交后执行，不在事务中则立即执行。
     */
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
