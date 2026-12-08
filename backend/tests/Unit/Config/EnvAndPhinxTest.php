<?php

declare(strict_types=1);

use app\common\config\Env;

test('Env reads typed environment values with safe defaults', function (): void {
    putenv('BIRD_TEST_STR=hello');
    putenv('BIRD_TEST_INT=42');
    putenv('BIRD_TEST_INT_BAD=not-int');
    putenv('BIRD_TEST_BOOL_TRUE=true');
    putenv('BIRD_TEST_BOOL_FALSE=0');
    putenv('BIRD_TEST_LIST=https://a.example.com, https://b.example.com , ');

    expect(Env::string('BIRD_TEST_STR', 'fallback'))->toBe('hello')
        ->and(Env::string('BIRD_TEST_MISSING', 'fallback'))->toBe('fallback')
        ->and(Env::int('BIRD_TEST_INT', 1))->toBe(42)
        ->and(Env::int('BIRD_TEST_INT_BAD', 99))->toBe(99)
        ->and(Env::bool('BIRD_TEST_BOOL_TRUE', false))->toBeTrue()
        ->and(Env::bool('BIRD_TEST_BOOL_FALSE', true))->toBeFalse()
        ->and(Env::list('BIRD_TEST_LIST'))->toBe(['https://a.example.com', 'https://b.example.com']);

    putenv('BIRD_TEST_STR');
    putenv('BIRD_TEST_INT');
    putenv('BIRD_TEST_INT_BAD');
    putenv('BIRD_TEST_BOOL_TRUE');
    putenv('BIRD_TEST_BOOL_FALSE');
    putenv('BIRD_TEST_LIST');
});

test('phinx.php resolves database settings from environment without hardcoded secrets', function (): void {
    putenv('DB_HOST=10.20.30.40');
    putenv('DB_PORT=3307');
    putenv('DB_DATABASE=bird_ci_db');
    putenv('DB_USERNAME=bird_user');
    putenv('DB_PASSWORD=bird_env_pass');

    /** @var array<string, mixed> $config */
    $config = require dirname(__DIR__, 3) . '/phinx.php';
    /** @var array<string, mixed> $environments */
    $environments = $config['environments'];
    /** @var array<string, mixed> $production */
    $production = $environments['production'];
    /** @var array<string, mixed> $paths */
    $paths = $config['paths'];

    expect($production['host'])->toBe('10.20.30.40')
        ->and($production['port'])->toBe(3307)
        ->and($production['name'])->toBe('bird_ci_db')
        ->and($production['user'])->toBe('bird_user')
        ->and($production['pass'])->toBe('bird_env_pass')
        ->and($production['charset'])->toBe('utf8mb4')
        ->and($paths['migrations'])->toBe([
            dirname(__DIR__, 3) . '/app/module/system/database/migrations',
            dirname(__DIR__, 3) . '/app/module/ops/database/migrations',
            '%%PHINX_CONFIG_DIR%%/database/migrations',
        ])
        ->and($paths['seeds'])->toBe([
            dirname(__DIR__, 3) . '/app/module/system/database/seeds',
            dirname(__DIR__, 3) . '/app/module/ops/database/seeds',
            '%%PHINX_CONFIG_DIR%%/database/seeds',
        ]);

    $rawSource = file_get_contents(dirname(__DIR__, 3) . '/phinx.php');
    expect($rawSource)->not->toContain('bird_env_pass');

    // 验证 APP_ENV=local/dev/testing/production 均自动映射到有效 Phinx 环境键
    $envMappings = [
        'local' => 'development',
        'dev' => 'development',
        'development' => 'development',
        'testing' => 'testing',
        'production' => 'production',
        'unknown-custom' => 'development',
    ];
    foreach ($envMappings as $appEnv => $expectedPhinxEnv) {
        putenv('APP_ENV=' . $appEnv);
        /** @var array{environments: array<string, mixed>} $loaded */
        $loaded = require dirname(__DIR__, 3) . '/phinx.php';
        expect($loaded['environments']['default_environment'])->toBe($expectedPhinxEnv)
            ->and(array_key_exists($expectedPhinxEnv, $loaded['environments']))->toBeTrue();
    }

    putenv('APP_ENV');
    putenv('DB_HOST');
    putenv('DB_PORT');
    putenv('DB_DATABASE');
    putenv('DB_USERNAME');
    putenv('DB_PASSWORD');
});
