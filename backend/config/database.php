<?php

declare(strict_types=1);

use app\common\config\Env;

Env::load(dirname(__DIR__));

return [
    'default' => Env::string('DB_CONNECTION', 'mysql'),
    'connections' => [
        'mysql' => [
            'driver' => 'mysql',
            'host' => Env::string('DB_HOST', '127.0.0.1'),
            'port' => Env::int('DB_PORT', 3306),
            'database' => Env::string('DB_DATABASE', 'bird_admin'),
            'username' => Env::string('DB_USERNAME', 'root'),
            'password' => Env::get('DB_PASSWORD', '') ?? '',
            'charset' => Env::string('DB_CHARSET', 'utf8mb4'),
            'collation' => Env::string('DB_COLLATION', 'utf8mb4_unicode_ci'),
            'prefix' => Env::get('DB_PREFIX', '') ?? '',
            'strict' => true,
            'engine' => null,
            'options' => [
                PDO::ATTR_EMULATE_PREPARES => false,
                \Pdo\Mysql::ATTR_FOUND_ROWS => true,
            ],
            'pool' => [
                'max_connections' => Env::int('DB_POOL_MAX', 5),
                'min_connections' => Env::int('DB_POOL_MIN', 1),
                'wait_timeout' => 3,
                'idle_timeout' => 60,
                'heartbeat_interval' => 50,
            ],
        ],
    ],
];
