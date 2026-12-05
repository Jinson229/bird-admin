<?php

declare(strict_types=1);

namespace app\common\database;

use Throwable;

/**
 * 事务提交后外部副作用重试耗尽时的失败补偿处理器契约。
 */
interface AfterCommitFailureHandlerInterface
{
    public function handle(
        string $connectionName,
        string $hookName,
        Throwable $exception,
        ?string $requestId,
    ): void;
}
