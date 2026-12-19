<?php

declare(strict_types=1);

use app\common\http\FallbackHandler;
use app\common\http\HealthController;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\i18n\LocaleMiddleware;
use app\common\module\ModuleRegistry;
use app\common\sse\SseController;
use Webman\Route;

Route::disableDefaultRoute();

Route::get('/api/v1/health', [HealthController::class, 'check'])
    ->name('common.health')
    ->setParams(['public' => true]);

Route::get('/api/v1/sse/notifications', [SseController::class, 'notifications'])
    ->name('common.sse.notifications')
    ->setParams(['auth_only' => true]);

$registry = ModuleRegistry::instance();
if (!$registry->isBooted()) {
    $registry->loadFromDirectory(app_path('module'));
}
$registry->registerRoutes();

Route::fallback([FallbackHandler::class, 'handle'])
    ->setParams(['public' => true])
    ->middleware([RequestIdMiddleware::class, CorsMiddleware::class, LocaleMiddleware::class]);
