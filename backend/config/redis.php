<?php

declare(strict_types=1);

use app\common\config\Env;

Env::load(dirname(__DIR__));

return [
    'default' => [
        'password' => Env::get('REDIS_PASSWORD', '') ?? '',
        'host' => Env::string('REDIS_HOST', '127.0.0.1'),
        'port' => Env::int('REDIS_PORT', 6379),
        'database' => Env::int('REDIS_DATABASE', 0),
        'pool' => [
            'max_connections' => Env::int('REDIS_POOL_MAX', 5),
            'min_connections' => Env::int('REDIS_POOL_MIN', 1),
            'wait_timeout' => 3,
            'idle_timeout' => 60,
            'heartbeat_interval' => 50,
        ],
    ],
];
