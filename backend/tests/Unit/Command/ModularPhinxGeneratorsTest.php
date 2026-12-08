<?php

declare(strict_types=1);

use app\command\DbMakeMigrationCommand;
use app\command\DbMakeSeedCommand;
use app\common\module\ModuleRegistry;
use Phinx\Config\Config as PhinxConfig;
use Phinx\Migration\CreationInterface;
use Phinx\Util\Util;
use Symfony\Component\Console\Application;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\BufferedOutput;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Tester\CommandTester;

/**
 * @return array{root: string, alpha: string, beta: string, global: string, registry: ModuleRegistry, config: PhinxConfig, prefix: string}
 */
function modularGeneratorFixture(): array
{
    $id = bin2hex(random_bytes(5));
    $root = dirname(__DIR__, 4) . '/temp/test-modular-generators-' . $id;
    $registry = new ModuleRegistry();
    $manifests = [];
    foreach (['alpha', 'beta'] as $module) {
        $dir = $root . '/' . $module;
        mkdir($dir . '/migrations', 0775, true);
        mkdir($dir . '/seeds', 0775, true);
        $manifests[] = ['source' => $dir . '/module.php', 'manifest' => [
            'name' => $module,
            'layer' => 'core',
            'migrations' => $dir . '/migrations',
            'seeds' => $dir . '/seeds',
        ]];
    }
    mkdir($root . '/global/migrations', 0775, true);
    mkdir($root . '/global/seeds', 0775, true);
    $registry->loadRawManifests($manifests);
    $config = new PhinxConfig([
        'paths' => [
            'migrations' => [...$registry->migrationPaths(), $root . '/global/migrations'],
            'seeds' => [...$registry->seedPaths(), $root . '/global/seeds'],
        ],
        'environments' => ['default_environment' => 'development', 'development' => ['adapter' => 'mysql', 'name' => 'unused']],
    ]);

    return ['root' => $root, 'alpha' => $root . '/alpha', 'beta' => $root . '/beta', 'global' => $root . '/global', 'registry' => $registry, 'config' => $config, 'prefix' => 'Probe' . $id];
}

/**
 * @param array{alpha: string, prefix: string} $fixture
 * @return list<int>
 */
function occupyModularMigrationVersions(array $fixture, bool $anonymous): array
{
    $versions = [];
    foreach (range(0, 4) as $offset) {
        $version = Util::getCurrentTimestamp($offset);
        $class = $anonymous ? 'V' . $version : $fixture['prefix'] . 'Occupied' . $offset;
        $name = $anonymous ? $version . '.php' : $version . Util::toSnakeCase($class) . '.php';
        file_put_contents($fixture['alpha'] . '/migrations/' . $name, '<?php declare(strict_types=1); class ' . $class . ' extends \\Phinx\\Migration\\AbstractMigration { public function change(): void {} }');
        $versions[] = (int) $version;
    }

    return $versions;
}

/**
 * Use a fresh PHP process because anonymous migrations reuse V<timestamp> across independent fixtures.
 * The process loads real generated files and leaves all fixtures in place.
 *
 * @param array{config: PhinxConfig} $fixture
 * @return array{migrations: array<int, string>, seeds: array<string, string>}
 */
function loadModularGeneratorFiles(array $fixture): array
{
    $code = <<<'PHP'
require $argv[1];
$config = new \Phinx\Config\Config([
    'paths' => json_decode($argv[2], true, flags: JSON_THROW_ON_ERROR),
    'environments' => ['development' => ['adapter' => 'mysql', 'name' => 'unused']],
]);
$manager = new \Phinx\Migration\Manager($config, new \Symfony\Component\Console\Input\ArrayInput([]), new \Symfony\Component\Console\Output\BufferedOutput());
$migrations = array_map(static fn($migration) => $migration->getName(), $manager->getMigrations('development'));
$seeds = array_map(static fn($seed) => $seed->getName(), $manager->getSeeds('development'));
echo json_encode(['migrations' => $migrations, 'seeds' => $seeds], JSON_THROW_ON_ERROR);
PHP;
    $process = proc_open([
        PHP_BINARY, '-r', $code, dirname(__DIR__, 3) . '/vendor/autoload.php',
        json_encode(['migrations' => $fixture['config']->getMigrationPaths(), 'seeds' => $fixture['config']->getSeedPaths()], JSON_THROW_ON_ERROR),
    ], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($process)) {
        throw new RuntimeException('Cannot start the migration and seed loading probe.');
    }
    $output = stream_get_contents($pipes[1]);
    $errors = stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $exit = proc_close($process);
    if ($exit !== 0) {
        throw new RuntimeException('Generated migrations or seeds cannot be loaded: ' . $errors . $output);
    }

    return json_decode($output, true, flags: JSON_THROW_ON_ERROR);
}

test('all migration generation modes produce globally loadable named and anonymous migrations', function (string $mode, bool $existingAnonymous, bool $anonymous): void {
    $f = modularGeneratorFixture();
    $occupied = occupyModularMigrationVersions($f, $existingAnonymous);
    $cmd = new DbMakeMigrationCommand();
    $cmd->setModuleRegistry($f['registry']);
    $cmd->setConfig($f['config']);
    $application = new Application();
    $application->addCommand($cmd);
    $tester = new CommandTester($cmd);
    $args = $anonymous ? [] : ['name' => $f['prefix'] . 'Generated'];
    $target = $f['beta'] . '/migrations';
    if ($mode === 'module') {
        $args['--module'] = 'beta';
    } elseif ($mode === 'path') {
        $args['--path'] = $target;
    } elseif ($mode === 'override') {
        $args['--module'] = 'beta';
        $target = $f['global'] . '/migrations';
        $args['--path'] = $target;
    } else {
        $tester->setInputs(['1']);
    }

    expect($tester->execute($args, ['interactive' => $mode === 'interactive']))->toBe(0);
    $files = Util::getFiles([$target]);
    expect($files)->toHaveCount(1);
    $version = Util::getVersionFromFileName(basename($files[0]));
    expect($occupied)->not->toContain($version);
    $migrations = loadModularGeneratorFiles($f)['migrations'];
    expect($migrations)->toHaveCount(6)
        ->and($migrations[$version])->toBe($anonymous ? 'V' . $version : $args['name']);
})->with([
    ['module', false, true],
    ['module', true, false],
    ['path', false, true],
    ['path', true, false],
    ['override', false, true],
    ['override', true, false],
    ['interactive', false, true],
]);

test('unscoped generators reject cross-directory migration and seed class duplicates before writing', function (): void {
    $f = modularGeneratorFixture();
    foreach ([DbMakeMigrationCommand::class, DbMakeSeedCommand::class] as $type) {
        $cmd = new $type();
        $cmd->setConfig($f['config']);
        $cmd->setModuleRegistry($f['registry']);
        $tester = new CommandTester($cmd);
        $dir = $type === DbMakeMigrationCommand::class ? 'migrations' : 'seeds';
        $name = $f['prefix'] . ($dir === 'migrations' ? 'SharedMigration' : 'SharedSeed');
        expect($tester->execute(['name' => $name, '--module' => 'alpha'], ['interactive' => false]))->toBe(0);
        expect(fn() => $tester->execute(['name' => $name, '--path' => $f['beta'] . '/' . $dir], ['interactive' => false]))->toThrow(InvalidArgumentException::class)
            ->and(Util::getFiles([$f['beta'] . '/' . $dir]))->toBe([]);
        expect($tester->execute(['name' => $name . 'Beta', '--path' => $f['beta'] . '/' . $dir], ['interactive' => false]))->toBe(0);
    }
    $loaded = loadModularGeneratorFiles($f);
    expect($loaded['migrations'])->toHaveCount(2)
        ->and($loaded['seeds'])->toHaveCount(2);
});

test('seed generators check class names in every directory selection mode', function (string $mode): void {
    $f = modularGeneratorFixture();
    $name = $f['prefix'] . 'SharedSeeder';
    $cmd = new DbMakeSeedCommand();
    $cmd->setConfig($f['config']);
    $cmd->setModuleRegistry($f['registry']);
    $application = new Application();
    $application->addCommand($cmd);
    $tester = new CommandTester($cmd);
    expect($tester->execute(['name' => $name, '--module' => 'alpha'], ['interactive' => false]))->toBe(0);
    $args = ['name' => strtoupper($name)];
    $target = $f['beta'] . '/seeds';
    if ($mode === 'module') {
        $args['--module'] = 'beta';
    } elseif ($mode === 'path') {
        $args['--path'] = $target;
    } elseif ($mode === 'override') {
        $args['--module'] = 'beta';
        $target = $f['global'] . '/seeds';
        $args['--path'] = $target;
    } else {
        $tester->setInputs(['1']);
    }
    expect(fn() => $tester->execute($args, ['interactive' => $mode === 'interactive']))->toThrow(InvalidArgumentException::class)
        ->and(Util::getFiles([$target]))->toBe([]);
    $args['name'] = $f['prefix'] . 'UniqueSeeder';
    if ($mode === 'interactive') {
        $tester->setInputs(['1']);
    }
    expect($tester->execute($args, ['interactive' => $mode === 'interactive']))->toBe(0)
        ->and(loadModularGeneratorFiles($f)['seeds'])->toHaveCount(2);
})->with(['module', 'path', 'override', 'interactive']);

final class ModularPhinxCreationProbe implements CreationInterface
{
    /** @var list<array{path: string, name: string}> */
    public static array $created = [];

    private InputInterface $input;

    private OutputInterface $output;

    public function __construct(?InputInterface $input = null, ?OutputInterface $output = null)
    {
        $this->input = $input ?? new ArrayInput([]);
        $this->output = $output ?? new BufferedOutput();
    }

    public function setInput(InputInterface $input): static
    {
        $this->input = $input;

        return $this;
    }

    public function setOutput(OutputInterface $output): static
    {
        $this->output = $output;

        return $this;
    }

    public function getInput(): InputInterface
    {
        return $this->input;
    }

    public function getOutput(): OutputInterface
    {
        return $this->output;
    }

    public function getMigrationTemplate(): string
    {
        return <<<'PHP'
<?php
declare(strict_types=1);
$namespaceDefinition
use $useClassName;
class $className extends $baseClassName {
    public const TEMPLATE_VERSION = '$version';
    public function change(): void {}
}
PHP;
    }

    public function postMigrationCreation(string $migrationFilename, string $className, string $baseClassName): void
    {
        self::$created[] = ['path' => $migrationFilename, 'name' => $className];
    }
}

test('custom Phinx templates and creation callbacks receive the final allocated version', function (): void {
    $f = modularGeneratorFixture();
    occupyModularMigrationVersions($f, false);
    $f['config']['aliases'] = ['probe-template' => ModularPhinxCreationProbe::class];
    $cmd = new DbMakeMigrationCommand();
    $cmd->setConfig($f['config']);
    $cmd->setModuleRegistry($f['registry']);
    $tester = new CommandTester($cmd);
    expect($tester->execute(['--module' => 'beta', '--class' => 'probe-template'], ['interactive' => false]))->toBe(0);
    $callback = ModularPhinxCreationProbe::$created[array_key_last(ModularPhinxCreationProbe::$created)];
    $version = Util::getVersionFromFileName(basename($callback['path']));
    expect($callback['name'])->toBe('V' . $version)
        ->and(file_get_contents($callback['path']))->toContain("TEMPLATE_VERSION = '" . $version . "'");
    expect(loadModularGeneratorFiles($f)['migrations'][$version])->toBe($callback['name']);

    $template = $f['root'] . '/custom-template.php';
    file_put_contents($template, (new ModularPhinxCreationProbe())->getMigrationTemplate());
    expect($tester->execute(['name' => $f['prefix'] . 'FileTemplate', '--path' => $f['global'] . '/migrations', '--template' => $template], ['interactive' => false]))->toBe(0);
    expect($tester->execute(['name' => $f['prefix'] . 'UpDown', '--path' => $f['global'] . '/migrations', '--style' => 'up_down'], ['interactive' => false]))->toBe(0);
    expect(loadModularGeneratorFiles($f)['migrations'])->toHaveCount(8);
});

test('migration version allocation follows calendar seconds at minute and year boundaries', function (string $current, string $expected): void {
    $allocate = new ReflectionMethod(DbMakeMigrationCommand::class, 'nextUniqueVersion');
    expect($allocate->invoke(null, $current, [(int) $current => true]))->toBe($expected);
})->with([
    ['20261208015959', '20261208020000'],
    ['20261231235959', '20270101000000'],
]);

test('migration creation rejects reserved class names before writing files', function (string $name): void {
    $f = modularGeneratorFixture();
    $cmd = new DbMakeMigrationCommand();
    $cmd->setConfig($f['config']);
    $cmd->setModuleRegistry($f['registry']);
    $tester = new CommandTester($cmd);
    expect(fn() => $tester->execute(['name' => $name, '--module' => 'beta'], ['interactive' => false]))->toThrow(InvalidArgumentException::class)
        ->and(Util::getFiles([$f['beta'] . '/migrations']))->toBe([]);
})->with(['Parent', 'Self', 'True', 'False', 'Null', 'Int', 'Float', 'String', 'Bool', 'Mixed', 'Never', 'Void', 'Object', 'Iterable', 'Class', 'Match']);
