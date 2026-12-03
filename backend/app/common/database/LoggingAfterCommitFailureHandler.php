<?php

declare(strict_types=1);

namespace app\common\database;

use Psr\Log\LoggerInterface;
use support\Log;
use Throwable;

final class LoggingAfterCommitFailureHandler implements AfterCommitFailureHandlerInterface
{
    private ?LoggerInterface $logger;

    public function __construct(?LoggerInterface $logger = null)
    {
        $this->logger = $logger;
    }

    public function handle(
        string $connectionName,
        string $hookName,
        Throwable $exception,
        ?string $requestId,
    ): void {
        $context = [
            'connection' => $connectionName,
            'hook' => $hookName,
            'request_id' => $requestId,
            'exception_class' => $exception::class,
            'message' => $exception->getMessage(),
        ];

        if ($this->logger !== null) {
            $this->logger->error('After-commit side-effect hook failed.', $context);

            return;
        }

        Log::error('After-commit side-effect hook failed.', $context);
    }
}
