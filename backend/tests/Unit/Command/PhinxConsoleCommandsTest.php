<?php

declare(strict_types=1);

use app\command\DbMakeMigrationCommand;
use app\command\DbMakeSeedCommand;
use app\command\DbMigrateCommand;
use app\command\DbRollbackCommand;
use app\command\DbSeedCommand;
use app\command\DbStatusCommand;
use Phinx\Config\Config as PhinxConfig;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Tester\CommandTester;

test('all 6 db:* Phinx commands expose native options and register cleanly in php webman list without colliding with built-in status', function (): void {
    $migrate = new DbMigrateCommand();
    expect($migrate->getDefinition()->hasOption('environment'))->toBeTrue()
        ->and($migrate->getDefinition()->hasOption('target'))->toBeTrue()
        ->and($migrate->getDefinition()->hasOption('dry-run'))->toBeTrue()
        ->and($migrate->getDefinition()->hasOption('fake'))->toBeTrue()
        ->and($migrate->getDefinition()->hasOption('configuration'))->toBeTrue();

    $rollback = new DbRollbackCommand();
    expect($rollback->getDefinition()->hasOption('environment'))->toBeTrue()
        ->and($rollback->getDefinition()->hasOption('target'))->toBeTrue()
        ->and($rollback->getDefinition()->hasOption('date'))->toBeTrue()
        ->and($rollback->getDefinition()->hasOption('configuration'))->toBeTrue();

    $status = new DbStatusCommand();
    expect($status->getDefinition()->hasOption('environment'))->toBeTrue()
        ->and($status->getDefinition()->hasOption('format'))->toBeTrue()
        ->and($status->getDefinition()->hasOption('configuration'))->toBeTrue();

    $seed = new DbSeedCommand();
    expect($seed->getDefinition()->hasOption('environment'))->toBeTrue()
        ->and($seed->getDefinition()->hasOption('seed'))->toBeTrue()
        ->and($seed->getDefinition()->hasOption('configuration'))->toBeTrue();

    $webmanBin = dirname(__DIR__, 3) . '/webman';
    $cmd = sprintf('%s %s list --no-ansi', escapeshellarg(PHP_BINARY), escapeshellarg($webmanBin));
    $lines = [];
    $exitCode = 0;
    exec($cmd, $lines, $exitCode);
    $output = implode("\n", $lines);

    expect($exitCode)->toBe(0)
        ->and($output)->toContain('db:migrate')
        ->and($output)->toContain('db:rollback')
        ->and($output)->toContain('db:status')
        ->and($output)->toContain('db:seed')
        ->and($output)->toContain('db:make-migration')
        ->and($output)->toContain('db:make-seed')
        ->and($output)->toContain('Get worker status');
});

test('db:make-migration and db:make-seed generate standard Phinx templates in configured paths', function (): void {
    $runId = date('YmdHis') . '_' . bin2hex(random_bytes(3));
    $sandboxRoot = dirname(__DIR__, 4) . '/temp/test-phinx-gen-' . $runId;
    $migrationsDir = $sandboxRoot . '/migrations';
    $seedsDir = $sandboxRoot . '/seeds';

    if (!is_dir($migrationsDir)) {
        mkdir($migrationsDir, 0775, true);
    }
    if (!is_dir($seedsDir)) {
        mkdir($seedsDir, 0775, true);
    }

    $phinxConfig = new PhinxConfig([
        'paths' => [
            'migrations' => $migrationsDir,
            'seeds' => $seedsDir,
        ],
        'environments' => [
            'default_migration_table' => 'phinxlog',
            'default_environment' => 'development',
            'development' => [
                'adapter' => 'mysql',
                'host' => '127.0.0.1',
                'name' => 'bird_admin',
                'user' => 'root',
                'pass' => '',
                'port' => 3306,
            ],
        ],
    ]);

    $makeMigration = new DbMakeMigrationCommand();
    $makeMigration->setConfig($phinxConfig);
    $migrationTester = new CommandTester($makeMigration);
    $migrationExit = $migrationTester->execute(['name' => 'ProbeConsoleMigration'], ['interactive' => false]);

    $makeSeed = new DbMakeSeedCommand();
    $makeSeed->setConfig($phinxConfig);
    $seedTester = new CommandTester($makeSeed);
    $seedExit = $seedTester->execute(['name' => 'ProbeConsoleSeeder'], ['interactive' => false]);

    $migrationFiles = glob($migrationsDir . '/*_probe_console_migration.php') ?: [];
    $seedFiles = glob($seedsDir . '/ProbeConsoleSeeder.php') ?: [];

    expect($migrationExit)->toBe(Command::SUCCESS)
        ->and($seedExit)->toBe(Command::SUCCESS)
        ->and($migrationFiles)->toHaveCount(1)
        ->and($seedFiles)->toHaveCount(1);
});

test('PhinxConfigOptionTrait resolves default backend/phinx.php regardless of cwd and respects explicit -c/--configuration option', function (): void {
    $statusCmd = new DbStatusCommand();
    $ref = new ReflectionMethod($statusCmd, 'locateConfigFile');
    $expectedDefault = realpath(dirname(__DIR__, 3) . '/phinx.php');
    expect($expectedDefault)->toBeString();

    // 1. 即使当前工作目录不在 backend/ 下，未传 -c 仍默认定位到 backend/phinx.php
    $originalCwd = getcwd();
    expect($originalCwd)->toBeString();
    chdir(sys_get_temp_dir());
    try {
        $defaultInput = new ArrayInput([], $statusCmd->getDefinition());
        $resolvedDefault = (string) $ref->invoke($statusCmd, $defaultInput);
        expect(realpath($resolvedDefault))->toBe($expectedDefault);

        // 2. 显式传入 -c 指定配置文件路径时优先使用显式路径
        $customInput = new ArrayInput(['--configuration' => $expectedDefault], $statusCmd->getDefinition());
        $resolvedCustom = (string) $ref->invoke($statusCmd, $customInput);
        expect(realpath($resolvedCustom))->toBe($expectedDefault);
    } finally {
        if (is_string($originalCwd)) {
            chdir($originalCwd);
        }
    }
});
