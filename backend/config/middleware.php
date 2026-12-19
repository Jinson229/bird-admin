<?php

declare(strict_types=1);

use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\OperationAuditMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\i18n\LocaleMiddleware;

return [
    '' => [
        RequestIdMiddleware::class,
        CorsMiddleware::class,
        LocaleMiddleware::class,
        AuthMiddleware::class,
        OperationAuditMiddleware::class,
        PermissionMiddleware::class,
    ],
];
