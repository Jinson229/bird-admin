<?php

declare(strict_types=1);

use app\common\config\Env;
use app\common\module\ModuleRegistry;

require_once __DIR__ . '/vendor/autoload.php';

Env::load(__DIR__);

// 将 APP_ENV=local/dev 显式映射到 Phinx 的 development 环境，避免默认执行迁移时因环境名不存在报错
$rawAppEnv = strtolower(trim(Env::string('APP_ENV', 'development')));
$defaultEnvironment = match ($rawAppEnv) {
    'production', 'prod' => 'production',
    'testing', 'test' => 'testing',
    default => 'development',
};

// 按模块 DAG 拓扑序收集已注册模块的 migrations/seeds 目录以保证路径列表确定性，并保留根 database/ 作为全局兜底；
// 注意：Phinx 实际执行顺序严格按 version_order => 'creation'（14 位时间戳）排序而非按模块 DAG，跨模块表严禁建立物理外键。
$moduleRegistry = new ModuleRegistry();
$moduleDir = __DIR__ . '/app/module';
if (is_dir($moduleDir)) {
    $moduleRegistry->loadFromDirectory($moduleDir);
}

$migrationPaths = array_values(array_unique(array_merge(
    $moduleRegistry->migrationPaths(),
    ['%%PHINX_CONFIG_DIR%%/database/migrations']
)));

$seedPaths = array_values(array_unique(array_merge(
    $moduleRegistry->seedPaths(),
    ['%%PHINX_CONFIG_DIR%%/database/seeds']
)));

return [
    'paths' => [
        'migrations' => $migrationPaths,
        'seeds' => $seedPaths,
    ],
    'environments' => [
        'default_migration_table' => 'phinxlog',
        'default_environment' => $defaultEnvironment,
        'production' => [
            'adapter' => 'mysql',
            'host' => Env::string('DB_HOST', '127.0.0.1'),
            'name' => Env::string('DB_DATABASE', 'bird_admin'),
            'user' => Env::string('DB_USERNAME', 'root'),
            'pass' => Env::get('DB_PASSWORD', '') ?? '',
            'port' => Env::int('DB_PORT', 3306),
            'charset' => Env::string('DB_CHARSET', 'utf8mb4'),
            'collation' => Env::string('DB_COLLATION', 'utf8mb4_unicode_ci'),
        ],
        'development' => [
            'adapter' => 'mysql',
            'host' => Env::string('DB_HOST', '127.0.0.1'),
            'name' => Env::string('DB_DATABASE', 'bird_admin'),
            'user' => Env::string('DB_USERNAME', 'root'),
            'pass' => Env::get('DB_PASSWORD', '') ?? '',
            'port' => Env::int('DB_PORT', 3306),
            'charset' => Env::string('DB_CHARSET', 'utf8mb4'),
            'collation' => Env::string('DB_COLLATION', 'utf8mb4_unicode_ci'),
        ],
        'testing' => [
            'adapter' => 'mysql',
            'host' => Env::string('TEST_DB_HOST', Env::string('DB_HOST', '127.0.0.1')),
            'name' => Env::string('TEST_DB_DATABASE', 'bird_admin_test'),
            'user' => Env::string('TEST_DB_USERNAME', Env::string('DB_USERNAME', 'root')),
            'pass' => Env::get('TEST_DB_PASSWORD', Env::get('DB_PASSWORD', '') ?? '') ?? '',
            'port' => Env::int('TEST_DB_PORT', Env::int('DB_PORT', 3306)),
            'charset' => Env::string('DB_CHARSET', 'utf8mb4'),
            'collation' => Env::string('DB_COLLATION', 'utf8mb4_unicode_ci'),
        ],
    ],
    'version_order' => 'creation',
];
