<?php

declare(strict_types=1);

return [
    support\bootstrap\Session::class,
    app\common\module\ModuleBootstrap::class,
    app\common\sse\SseWorkerBootstrap::class,
];
