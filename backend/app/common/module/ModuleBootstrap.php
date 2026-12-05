<?php

declare(strict_types=1);

namespace app\common\module;

use app\common\config\Env;
use app\common\event\EventBus;
use Webman\Bootstrap;
use Workerman\Worker;

/**
 * Worker 启动引导器：一次性加载环境变量、校验并注册所有模块清单及事件监听器（fail-fast）。
 */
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
