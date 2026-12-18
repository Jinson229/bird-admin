<?php

declare(strict_types=1);

use app\common\config\Env;
use app\common\sse\SseConfig;

Env::load(dirname(__DIR__));

return SseConfig::fromEnv();
