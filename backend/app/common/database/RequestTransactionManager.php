<?php

declare(strict_types=1);

namespace app\common\database;

use app\common\http\RequestId;
use Illuminate\Database\Connection;
use Illuminate\Database\DatabaseTransactionsManager;
use Throwable;

final class RequestTransactionManager extends DatabaseTransactionsManager
{
    /**
     * @var array<string, array<int, list<array{callback: callable, name: string, retries: int}>>>
     */
    private array $frames = [];

    /**
     * @var array<string, Connection>
     */
    private array $attachedConnections = [];

    private AfterCommitFailureHandlerInterface $failureHandler;

    public function __construct(?AfterCommitFailureHandlerInterface $failureHandler = null)
    {
        parent::__construct();
        $this->failureHandler = $failureHandler ?? new LoggingAfterCommitFailureHandler();
    }

    public function setFailureHandler(AfterCommitFailureHandlerInterface $failureHandler): void
    {
        $this->failureHandler = $failureHandler;
    }

    public function attach(Connection $connection): void
    {
        $name = self::connectionKey($connection);
        $this->attachedConnections[$name] = $connection;
        $connection->setTransactionManager($this);
    }

    public function detachAll(): void
    {
        foreach ($this->attachedConnections as $connection) {
            $connection->unsetTransactionManager();
        }
        $this->attachedConnections = [];
        $this->frames = [];
    }

    public function registerAfterCommit(
        Connection $connection,
        callable $callback,
        string $hookName = 'anonymous',
        int $retries = 0,
    ): void {
        $this->attach($connection);
        $connName = self::connectionKey($connection);
        $level = $connection->transactionLevel();
        $entry = [
            'callback' => $callback,
            'name' => $hookName,
            'retries' => max(0, $retries),
        ];

        if ($level <= 0) {
            $this->executeSingleHook($connName, $entry);

            return;
        }

        $this->frames[$connName][$level][] = $entry;
    }

    /**
     * @param string $connection
     * @param int $level
     */
    public function begin($connection, $level): void
    {
        $connName = (string) $connection;
        if (!isset($this->frames[$connName][$level])) {
            $this->frames[$connName][$level] = [];
        }
    }

    /**
     * @param string $connection
     * @param int $levelBeingCommitted
     * @param int $newTransactionLevel
     * @return array{}
     */
    public function commit($connection, $levelBeingCommitted, $newTransactionLevel): array
    {
        $connName = (string) $connection;
        $committedHooks = [];

        if (isset($this->frames[$connName])) {
            ksort($this->frames[$connName]);
            foreach ($this->frames[$connName] as $level => $hooks) {
                if ($level >= $levelBeingCommitted) {
                    foreach ($hooks as $hook) {
                        $committedHooks[] = $hook;
                    }
                    unset($this->frames[$connName][$level]);
                }
            }
        }

        if ($newTransactionLevel > 0) {
            if ($committedHooks !== []) {
                if (!isset($this->frames[$connName][$newTransactionLevel])) {
                    $this->frames[$connName][$newTransactionLevel] = [];
                }
                foreach ($committedHooks as $hook) {
                    $this->frames[$connName][$newTransactionLevel][] = $hook;
                }
            }

            return [];
        }

        $allReadyHooks = [];
        if (isset($this->frames[$connName])) {
            ksort($this->frames[$connName]);
            foreach ($this->frames[$connName] as $hooks) {
                foreach ($hooks as $hook) {
                    $allReadyHooks[] = $hook;
                }
            }
            unset($this->frames[$connName]);
        }

        foreach ($committedHooks as $hook) {
            $allReadyHooks[] = $hook;
        }

        foreach ($allReadyHooks as $hook) {
            $this->executeSingleHook($connName, $hook);
        }

        return [];
    }

    /**
     * @param string $connection
     * @param int $newTransactionLevel
     */
    public function rollback($connection, $newTransactionLevel): void
    {
        $connName = (string) $connection;
        if (!isset($this->frames[$connName])) {
            return;
        }

        if ($newTransactionLevel <= 0) {
            unset($this->frames[$connName]);

            return;
        }

        foreach (array_keys($this->frames[$connName]) as $level) {
            if ($level > $newTransactionLevel) {
                unset($this->frames[$connName][$level]);
            }
        }
    }

    public function pendingCount(?string $connectionName = null): int
    {
        $count = 0;
        if ($connectionName !== null) {
            foreach ($this->frames[$connectionName] ?? [] as $hooks) {
                $count += count($hooks);
            }

            return $count;
        }

        foreach ($this->frames as $byLevel) {
            foreach ($byLevel as $hooks) {
                $count += count($hooks);
            }
        }

        return $count;
    }

    /**
     * @param array{callback: callable, name: string, retries: int} $entry
     */
    private function executeSingleHook(string $connectionName, array $entry): void
    {
        $attempts = $entry['retries'] + 1;
        $lastException = null;

        for ($attempt = 1; $attempt <= $attempts; $attempt++) {
            try {
                ($entry['callback'])();

                return;
            } catch (Throwable $e) {
                $lastException = $e;
            }
        }

        if ($lastException !== null) {
            try {
                $this->failureHandler->handle(
                    $connectionName,
                    $entry['name'],
                    $lastException,
                    RequestId::current()
                );
            } catch (Throwable $handlerException) {
                $this->safelyRecordHandlerFailure(
                    $connectionName,
                    $entry['name'],
                    $lastException,
                    $handlerException
                );
            }
        }
    }

    private function safelyRecordHandlerFailure(
        string $connectionName,
        string $hookName,
        Throwable $originalException,
        Throwable $handlerException,
    ): void {
        try {
            if (\Webman\Config::get('log.default') !== null) {
                \support\Log::error('After-commit failure handler threw an exception.', [
                    'connection' => $connectionName,
                    'hook' => $hookName,
                    'request_id' => RequestId::current(),
                    'original_exception' => $originalException->getMessage(),
                    'handler_exception' => $handlerException->getMessage(),
                ]);
            }
        } catch (Throwable) {
            // Never allow secondary logging failures to escape after commit or block remaining callbacks.
        }
    }

    private static function connectionKey(Connection $connection): string
    {
        $name = $connection->getName();

        return is_string($name) && $name !== '' ? $name : BaseTable::CONNECTION;
    }
}
