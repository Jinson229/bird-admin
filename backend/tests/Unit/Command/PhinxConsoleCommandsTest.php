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
        ->and($migrate->getDefinition()->hasOption('configuration'))->toBeTrue()
        ->and($migrate->getDefinition()->hasOption('module'))->toBeTrue();

    $rollback = new DbRollbackCommand();
    expect($rollback->getDefinition()->hasOption('environment'))->toBeTrue()
        ->and($rollback->getDefinition()->hasOption('target'))->toBeTrue()
        ->and($rollback->getDefinition()->hasOption('date'))->toBeTrue()
        ->and($rollback->getDefinition()->hasOption('configuration'))->toBeTrue()
        ->and($rollback->getDefinition()->hasOption('module'))->toBeTrue();

    $status = new DbStatusCommand();
    expect($status->getDefinition()->hasOption('environment'))->toBeTrue()
        ->and($status->getDefinition()->hasOption('format'))->toBeTrue()
        ->and($status->getDefinition()->hasOption('configuration'))->toBeTrue()
        ->and($status->getDefinition()->hasOption('module'))->toBeTrue();

    $seed = new DbSeedCommand();
    expect($seed->getDefinition()->hasOption('environment'))->toBeTrue()
        ->and($seed->getDefinition()->hasOption('seed'))->toBeTrue()
        ->and($seed->getDefinition()->hasOption('configuration'))->toBeTrue()
        ->and($seed->getDefinition()->hasOption('module'))->toBeTrue();

    expect((new DbMakeMigrationCommand())->getDefinition()->hasOption('module'))->toBeTrue()
        ->and((new DbMakeSeedCommand())->getDefinition()->hasOption('module'))->toBeTrue();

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

test('PhinxConfigOptionTrait scopes migration and seed paths strictly to target --module and rejects unknown modules', function (): void {
    $cmd = new DbStatusCommand();
    /** @var array<string, mixed> $baseArray */
    $baseArray = require dirname(__DIR__, 3) . '/phinx.php';
    $cmd->setConfig(new PhinxConfig($baseArray, dirname(__DIR__, 3) . '/phinx.php'));

    $input = new ArrayInput(['--module' => 'ops'], $cmd->getDefinition());
    $cmd->bootstrap($input, new \Symfony\Component\Console\Output\BufferedOutput());

    expect($cmd->getConfig()->getMigrationPaths())->toBe([
        dirname(__DIR__, 3) . '/app/module/ops/database/migrations',
    ])
        ->and($cmd->getConfig()->getSeedPaths())->toBe([
            dirname(__DIR__, 3) . '/app/module/ops/database/seeds',
        ]);

    // 未知模块名必须明确抛出 ModuleConfigException
    $badCmd = new DbStatusCommand();
    $badCmd->setConfig(new PhinxConfig($baseArray, dirname(__DIR__, 3) . '/phinx.php'));
    expect(static function () use ($badCmd): void {
        $badCmd->bootstrap(
            new ArrayInput(['--module' => 'non_existent_mod'], $badCmd->getDefinition()),
            new \Symfony\Component\Console\Output\BufferedOutput()
        );
    })->toThrow(\app\common\module\ModuleConfigException::class);

    // P1 回归：复用同一命令对象在全站 -> --module=ops -> 全站间切换，必须恢复基线配置并重建全新 Manager
    $reusedCmd = new DbRollbackCommand();
    $reusedCmd->setConfig(new PhinxConfig($baseArray, dirname(__DIR__, 3) . '/phinx.php'));
    $buf = new \Symfony\Component\Console\Output\BufferedOutput();

    $reusedCmd->bootstrap(new ArrayInput([], $reusedCmd->getDefinition()), $buf);
    $mgrGlobal1 = $reusedCmd->getManager();
    expect($reusedCmd->getConfig()->getMigrationPaths())->toHaveCount(3);

    $reusedCmd->bootstrap(new ArrayInput(['--module' => 'ops'], $reusedCmd->getDefinition()), $buf);
    $mgrOps = $reusedCmd->getManager();
    expect($mgrOps)->not->toBe($mgrGlobal1)
        ->and($reusedCmd->getConfig()->getMigrationPaths())->toBe([
            dirname(__DIR__, 3) . '/app/module/ops/database/migrations',
        ]);

    $reusedCmd->bootstrap(new ArrayInput([], $reusedCmd->getDefinition()), $buf);
    $mgrGlobal2 = $reusedCmd->getManager();
    expect($mgrGlobal2)->not->toBe($mgrOps)
        ->and($reusedCmd->getConfig()->getMigrationPaths())->toHaveCount(3);
});

test('modular db:* generators enforce cross-module global uniqueness, auto-create dirs for brand-new modules, and allow seed-only modules', function (): void {
    $runId = date('YmdHis') . '_' . bin2hex(random_bytes(3));
    $sandbox = dirname(__DIR__, 4) . '/temp/test-modular-phinx-' . $runId;
    $modAlpha = $sandbox . '/modules/alpha';
    $modBeta = $sandbox . '/modules/beta';
    $modFresh = $sandbox . '/modules/freshmod';
    $modSeedOnly = $sandbox . '/modules/seedonly';

    mkdir($modAlpha . '/database/migrations', 0775, true);
    mkdir($modAlpha . '/database/seeds', 0775, true);
    mkdir($modBeta . '/database/migrations', 0775, true);
    mkdir($modBeta . '/database/seeds', 0775, true);
    mkdir($modFresh, 0775, true);
    mkdir($modSeedOnly . '/database/seeds', 0775, true);

    file_put_contents($modAlpha . '/module.php', "<?php\ndeclare(strict_types=1);\nreturn ['name'=>'alpha','layer'=>'core','requires'=>[],'routes'=>null,'migrations'=>__DIR__.'/database/migrations','seeds'=>__DIR__.'/database/seeds','permissions'=>[],'listeners'=>[]];\n");
    file_put_contents($modBeta . '/module.php', "<?php\ndeclare(strict_types=1);\nreturn ['name'=>'beta','layer'=>'business','requires'=>['alpha'],'routes'=>null,'migrations'=>__DIR__.'/database/migrations','seeds'=>__DIR__.'/database/seeds','permissions'=>[],'listeners'=>[]];\n");
    file_put_contents($modFresh . '/module.php', "<?php\ndeclare(strict_types=1);\nreturn ['name'=>'freshmod','layer'=>'business','requires'=>[],'routes'=>null,'permissions'=>[],'listeners'=>[]];\n");
    file_put_contents($modSeedOnly . '/module.php', "<?php\ndeclare(strict_types=1);\nreturn ['name'=>'seedonly','layer'=>'business','requires'=>[],'routes'=>null,'seeds'=>__DIR__.'/database/seeds','permissions'=>[],'listeners'=>[]];\n");

    $reg = new \app\common\module\ModuleRegistry();
    $reg->loadFromDirectory($sandbox . '/modules');

    $baseConfig = new PhinxConfig([
        'paths' => [
            'migrations' => $reg->migrationPaths(),
            'seeds' => $reg->seedPaths(),
        ],
        'environments' => [
            'default_migration_table' => 'phinxlog',
            'default_environment' => 'development',
            'development' => ['adapter' => 'mysql', 'host' => '127.0.0.1', 'name' => 'bird_admin', 'user' => 'root', 'pass' => '', 'port' => 3306],
        ],
    ]);

    // 1. P2 #4：新模块 freshmod 尚未建立 database/ 目录，首次生成迁移与种子自动创建目录并成功
    $makeMig = new DbMakeMigrationCommand();
    $makeMig->setModuleRegistry($reg);
    $makeMig->setConfig($baseConfig);
    $migTester = new CommandTester($makeMig);
    expect($migTester->execute(['name' => 'CreateFreshItemTable', '--module' => 'freshmod'], ['interactive' => false]))->toBe(Command::SUCCESS)
        ->and(glob($modFresh . '/database/migrations/*_create_fresh_item_table.php') ?: [])->toHaveCount(1);

    $makeSeed = new DbMakeSeedCommand();
    $makeSeed->setModuleRegistry($reg);
    $makeSeed->setConfig($baseConfig);
    $seedTester = new CommandTester($makeSeed);
    expect($seedTester->execute(['name' => 'FreshItemSeeder', '--module' => 'freshmod'], ['interactive' => false]))->toBe(Command::SUCCESS)
        ->and(is_file($modFresh . '/database/seeds/FreshItemSeeder.php'))->toBeTrue();

    // 2. P2 #2：跨模块同名迁移类 & 同秒版本号冲突检查
    expect($migTester->execute(['name' => 'CreateSharedNameTable', '--module' => 'alpha'], ['interactive' => false]))->toBe(Command::SUCCESS);
    expect(static fn() => $migTester->execute(['name' => 'CreateSharedNameTable', '--module' => 'beta'], ['interactive' => false]))
        ->toThrow(InvalidArgumentException::class);

    expect($migTester->execute(['name' => 'CreateBetaUniqueTable', '--module' => 'beta'], ['interactive' => false]))->toBe(Command::SUCCESS);
    $betaFiles = glob($modBeta . '/database/migrations/*_create_beta_unique_table.php') ?: [];
    expect($betaFiles)->toHaveCount(1);

    // 跨模块同名 Seeder 拒绝生成
    expect($seedTester->execute(['name' => 'SharedDemoSeeder', '--module' => 'alpha'], ['interactive' => false]))->toBe(Command::SUCCESS);
    expect(static fn() => $seedTester->execute(['name' => 'SharedDemoSeeder', '--module' => 'beta'], ['interactive' => false]))
        ->toThrow(InvalidArgumentException::class);

    // 3. P2 #5：仅声明 seeds（无 migrations）的模块允许执行 db:seed --module，仅拒绝 db:migrate --module
    $seedCmd = new DbSeedCommand();
    $seedCmd->setModuleRegistry($reg);
    $seedCmd->setConfig($baseConfig);
    $seedCmd->bootstrap(new ArrayInput(['--module' => 'seedonly'], $seedCmd->getDefinition()), new \Symfony\Component\Console\Output\BufferedOutput());
    expect($seedCmd->getConfig()->getSeedPaths())->toBe([$modSeedOnly . '/database/seeds']);

    $migCmd = new DbMigrateCommand();
    $migCmd->setModuleRegistry($reg);
    $migCmd->setConfig($baseConfig);
    expect(static function () use ($migCmd): void {
        $migCmd->bootstrap(new ArrayInput(['--module' => 'seedonly'], $migCmd->getDefinition()), new \Symfony\Component\Console\Output\BufferedOutput());
    })->toThrow(InvalidArgumentException::class);
});
