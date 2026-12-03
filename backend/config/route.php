<?php

declare(strict_types=1);

use app\common\http\FallbackHandler;
use app\common\http\HealthController;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\http\RouteMeta;
use app\common\module\ModuleRegistry;
use Webman\Route;

Route::disableDefaultRoute();

$routeMeta = RouteMeta::instance();

$routeMeta->markPublic(
    Route::get('/api/v1/health', [HealthController::class, 'check'])->name('common.health')
);

$registry = ModuleRegistry::instance();
if (!$registry->isBooted()) {
    $registry->loadFromDirectory(app_path('module'));
}
$registry->registerRoutes();

$routeMeta->markPublic(
    Route::fallback([FallbackHandler::class, 'handle'])
        ->middleware([RequestIdMiddleware::class, CorsMiddleware::class])
);
