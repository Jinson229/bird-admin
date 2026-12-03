<?php

declare(strict_types=1);

namespace app\common\database;

use Throwable;

interface AfterCommitFailureHandlerInterface
{
    public function handle(
        string $connectionName,
        string $hookName,
        Throwable $exception,
        ?string $requestId,
    ): void;
}
