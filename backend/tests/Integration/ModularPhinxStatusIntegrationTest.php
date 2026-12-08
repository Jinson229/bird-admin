<?php

declare(strict_types=1);

use app\command\DbMigrateCommand;
use app\command\DbStatusCommand;
use app\common\module\ModuleRegistry;
use Phinx\Config\Config as PhinxConfig;
use Symfony\Component\Console\Tester\CommandTester;

test('real MySQL module status excludes other modules anonymous migrations and preserves missing-file errors', function (): void {
    $connection = openRealMySqlTestConnection();
    if ($connection === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 to run real modular Phinx status tests.');
    }

    $id = bin2hex(random_bytes(5));
    $root = dirname(__DIR__, 3) . '/temp/test-modular-status-' . $id;
    $manifests = [];
    foreach (['alpha', 'beta'] as $module) {
        mkdir($root . '/' . $module . '/migrations', 0775, true);
        $manifests[] = ['source' => $root . '/' . $module . '/module.php', 'manifest' => [
            'name' => $module, 'layer' => 'core', 'migrations' => $root . '/' . $module . '/migrations',
        ]];
    }
    $registry = new ModuleRegistry();
    $registry->loadRawManifests($manifests);
    $betaName = 'Probe' . $id . 'BetaMigration';
    file_put_contents($root . '/alpha/migrations/20200102000000.php', '<?php class V20200102000000 extends \\Phinx\\Migration\\AbstractMigration { public function change(): void {} }');
    file_put_contents($root . '/beta/migrations/20200101000000_probe' . $id . '_beta_migration.php', '<?php class ' . $betaName . ' extends \\Phinx\\Migration\\AbstractMigration { public function change(): void {} }');
    $table = '_bird_modular_status_' . $id;
    $config = new PhinxConfig([
        'paths' => ['migrations' => $registry->migrationPaths(), 'seeds' => []],
        'environments' => [
            'default_environment' => 'testing', 'default_migration_table' => $table,
            'testing' => ['name' => $connection->getDatabaseName(), 'connection' => $connection->getPdo()],
        ],
    ]);

    $migrate = new DbMigrateCommand();
    $migrate->setConfig($config);
    $migrate->setModuleRegistry($registry);
    $migrateTester = new CommandTester($migrate);
    expect($migrateTester->execute(['--module' => 'alpha']))->toBe(0);

    $status = new DbStatusCommand();
    $status->setConfig($config);
    $status->setModuleRegistry($registry);
    $tester = new CommandTester($status);
    expect($tester->execute(['--module' => 'beta']))->toBe(DbStatusCommand::CODE_STATUS_DOWN)
        ->and($tester->getDisplay())->toContain($betaName)
        ->not->toContain('V20200102000000')
        ->not->toContain('MISSING');

    expect($migrateTester->execute([]))->toBe(0)
        ->and($tester->execute([]))->toBe(0);
    expect($tester->execute(['--module' => 'beta', '--format' => 'json']))->toBe(0);
    $lines = explode("\n", trim($tester->getDisplay()));
    $json = json_decode($lines[array_key_last($lines)], true, flags: JSON_THROW_ON_ERROR);
    expect($json['has_missing'])->toBeFalse()
        ->and($json['has_down'])->toBeFalse()
        ->and($json['migrations'])->toHaveCount(1)
        ->and($json['migrations'][0]['id'])->toBe('20200101000000');

    $connection->table($table)->insert([
        'version' => 20200103000000, 'migration_name' => 'MissingModularMigration',
        'start_time' => '2020-01-03 00:00:00', 'end_time' => '2020-01-03 00:00:00', 'breakpoint' => 0,
    ]);
    expect($tester->execute(['--module' => 'beta', '--format' => 'json']))->toBe(DbStatusCommand::CODE_STATUS_MISSING);
    $lines = explode("\n", trim($tester->getDisplay()));
    $json = json_decode($lines[array_key_last($lines)], true, flags: JSON_THROW_ON_ERROR);
    expect($json['has_missing'])->toBeTrue()
        ->and($json['migrations'])->toHaveCount(2)
        ->and($json['migrations'][1]['name'])->toBe('MissingModularMigration')
        ->and($json['migrations'][1]['missing'])->toBeTrue();
    expect($tester->execute(['--module' => 'beta']))->toBe(DbStatusCommand::CODE_STATUS_MISSING)
        ->and($tester->getDisplay())->toContain('MissingModularMigration  ** MISSING MIGRATION FILE **')
        ->not->toContain('V20200102000000');
})->group('integration');
