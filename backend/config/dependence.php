<?php

declare(strict_types=1);

use app\common\auth\AuthenticatorInterface;
use app\common\auth\DenyAllAuthenticator;
use app\common\database\AfterCommitFailureHandlerInterface;
use app\common\database\LoggingAfterCommitFailureHandler;

return [
    AuthenticatorInterface::class => static fn(): AuthenticatorInterface => new DenyAllAuthenticator(),
    AfterCommitFailureHandlerInterface::class => static fn(): AfterCommitFailureHandlerInterface => new LoggingAfterCommitFailureHandler(),
];
