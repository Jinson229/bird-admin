<?php

declare(strict_types=1);

namespace app\common\module;

use app\common\config\Env;
use app\common\event\EventBus;
use app\common\i18n\Translator;
use app\common\runtime\WorkerClock;
use Webman\Bootstrap;
use Workerman\Worker;

/**
 * Worker 启动引导器：记录进程启动单调时钟，一次性加载环境变量、校验并注册所有模块清单、语言包及事件监听器（fail-fast，顺序无关幂等）。
 */
final class ModuleBootstrap implements Bootstrap
{
    public static function start(?Worker $worker): void
    {
        WorkerClock::markBooted();
        Env::load(base_path());

        $registry = ModuleRegistry::instance();
        if (!$registry->isBooted()) {
            $registry->loadFromDirectory(app_path('module'));
        }

        Translator::registerFromRegistry($registry);

        $bus = EventBus::instance();
        if (!$bus->isFrozen()) {
            $registry->assembleEventBus($bus);
        }
    }
}
