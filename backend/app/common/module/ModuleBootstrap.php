<?php

declare(strict_types=1);

namespace app\common\module;

use app\common\config\Env;
use app\common\event\EventBus;
use Webman\Bootstrap;
use Workerman\Worker;

final class ModuleBootstrap implements Bootstrap
{
    public static function start(?Worker $worker): void
    {
        Env::load(base_path());

        $registry = ModuleRegistry::instance();
        if ($registry->isBooted()) {
            return;
        }

        $registry->loadFromDirectory(app_path('module'));
        $registry->assembleEventBus(EventBus::instance());
    }
}
