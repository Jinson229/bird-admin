<?php

declare(strict_types=1);

use app\common\config\Env;
use support\Request;

Env::load(dirname(__DIR__));

return [
    'env' => Env::string('APP_ENV', 'production'),
    'debug' => Env::bool('APP_DEBUG', false),
    'key' => Env::string('APP_KEY', ''),
    'error_reporting' => E_ALL,
    'default_timezone' => Env::string('APP_TIMEZONE', 'Asia/Shanghai'),
    'request_class' => Request::class,
    'public_path' => base_path() . DIRECTORY_SEPARATOR . 'public',
    'runtime_path' => base_path(false) . DIRECTORY_SEPARATOR . 'runtime',
    'controller_suffix' => 'Controller',
    'controller_reuse' => false,
];
