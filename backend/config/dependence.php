<?php

declare(strict_types=1);

use app\common\auth\AuthenticatorInterface;
use app\common\auth\SessionRevalidatorInterface;
use app\common\database\AfterCommitFailureHandlerInterface;
use app\common\database\LoggingAfterCommitFailureHandler;
use app\module\system\service\RedisSessionRevalidator;
use app\module\system\service\RedisTokenAuthenticator;
use support\Container;

return [
    AuthenticatorInterface::class => static fn(): AuthenticatorInterface => Container::get(RedisTokenAuthenticator::class),
    SessionRevalidatorInterface::class => static fn(): SessionRevalidatorInterface => Container::get(RedisSessionRevalidator::class),
    AfterCommitFailureHandlerInterface::class => static fn(): AfterCommitFailureHandlerInterface => new LoggingAfterCommitFailureHandler(),
];
