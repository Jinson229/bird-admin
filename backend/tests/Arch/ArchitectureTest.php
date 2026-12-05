<?php

declare(strict_types=1);

use app\common\module\ModuleRegistry;
use Tests\Arch\AstArchitectureInspector;

/**
 * @return list<string>
 */
function collectPhpFiles(string $directory): array
{
    if (!is_dir($directory)) {
        return [];
    }

    $files = [];
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($directory, FilesystemIterator::SKIP_DOTS)
    );

    /** @var SplFileInfo $file */
    foreach ($iterator as $file) {
        if ($file->isFile() && $file->getExtension() === 'php') {
            $path = $file->getPathname();
            if (str_contains(str_replace('\\', '/', $path), 'tests/Fixtures/Invalid/')) {
                continue;
            }
            $files[] = $path;
        }
    }

    sort($files);

    return $files;
}

test('all backend common, module, and test source files pass AST architecture and boundary rules', function (): void {
    $backendDir = dirname(__DIR__, 2);
    $inspector = new AstArchitectureInspector();

    $registry = new ModuleRegistry();
    $registry->loadFromDirectory($backendDir . '/app/module');

    /** @var array<string, list<string>> $moduleRequires */
    $moduleRequires = [];
    foreach ($registry->orderedModules() as $manifest) {
        $moduleRequires[$manifest['name']] = $manifest['requires'];
    }

    $allViolations = [];

    $scanTargets = [
        ['dir' => $backendDir . '/app/command', 'scope' => 'command'],
        ['dir' => $backendDir . '/app/common', 'scope' => 'common'],
        ['dir' => $backendDir . '/app/module', 'scope' => 'module'],
        ['dir' => $backendDir . '/tests', 'scope' => 'test'],
    ];

    foreach ($scanTargets as $target) {
        foreach (collectPhpFiles($target['dir']) as $filePath) {
            $relative = ltrim(str_replace('\\', '/', substr($filePath, strlen($backendDir))), '/');
            $code = file_get_contents($filePath);
            expect($code)->toBeString();
            /** @var string $code */
            $violations = $inspector->inspectCode($code, $relative, $target['scope'], $moduleRequires);
            foreach ($violations as $violation) {
                $allViolations[] = $violation;
            }
        }
    }

    expect($allViolations)->toBe([]);
});

test('framework Monitor process is explicitly exempt from request-path architecture scans', function (): void {
    $monitorPath = dirname(__DIR__, 2) . '/app/process/Monitor.php';
    expect(is_file($monitorPath))->toBeTrue();

    $commonAndModuleFiles = array_merge(
        collectPhpFiles(dirname(__DIR__, 2) . '/app/common'),
        collectPhpFiles(dirname(__DIR__, 2) . '/app/module')
    );

    expect($commonAndModuleFiles)->not->toContain($monitorPath);
});

test('all BaseTable subclasses declare zero static properties via Reflection', function (): void {
    $ref = new ReflectionClass(\app\common\database\BaseTable::class);
    $staticProps = $ref->getProperties(ReflectionProperty::IS_STATIC);

    expect($staticProps)->toBe([]);
});

test('AST inspector catches inline FQCN cross-module bypasses, raw Builder writes, Controller DB/Table access, ORM, readonly, and runtime hazards', function (): void {
    $inspector = new AstArchitectureInspector();
    $requires = [
        'order' => ['system'],
        'system' => [],
    ];

    // 1. Valid cross-module api/ and event/ references pass
    $validCrossModule = <<<'PHP'
<?php
declare(strict_types=1);
namespace app\module\order\service;

final class OrderService
{
    public function sync(): array
    {
        $event = new \app\module\system\event\UserDeletingEvent();
        return \app\module\system\api\UserApi::findByIds([1, 2]);
    }
}
PHP;
    expect($inspector->inspectCode($validCrossModule, 'app/module/order/service/OrderService.php', 'module', $requires))
        ->toBe([]);

    // 2. Inline FQCN bypass to another module's internal table/ & undeclared module fails even without `use`
    $fqcnBypass = <<<'PHP'
<?php
declare(strict_types=1);
namespace app\module\order\service;

final class EvilOrderService
{
    public function cheat(\app\module\system\service\UserService $svc): void
    {
        \app\module\system\table\UserTable::find(1);
        \app\module\secret\api\SecretApi::leak();
    }
}
PHP;
    $fqcnViolations = $inspector->inspectCode($fqcnBypass, 'app/module/order/service/EvilOrderService.php', 'module', $requires);
    expect(implode("\n", $fqcnViolations))
        ->toContain('may only reference api/ or event/ of "system"')
        ->toContain('UserTable')
        ->toContain('undeclared module "secret"');

    // 3. Raw Builder write bypass (including incrementEach/decrementEach/updateFrom/insertOrIgnoreUsing), SELECT *, and local-var/param Connection bypasses fail
    $rawWriteBypass = <<<'PHP'
<?php
declare(strict_types=1);
namespace app\module\order\service;

use Illuminate\Database\Connection;

final class RawWriteService
{
    public function bypass(Connection $injectedConn): void
    {
        \app\module\order\table\OrderTable::query()->where('id', 1)->update(['status' => 9]);
        \app\module\order\table\OrderTable::query()->where('id', 1)->incrementEach(['is_admin' => 1]);
        \app\module\order\table\OrderTable::query()->where('id', 1)->decrementEach(['balance' => 1]);
        \app\module\order\table\OrderTable::query()->updateFrom(['status' => 2]);
        \app\module\order\table\OrderTable::query()->insert(['total' => 0]);
        \app\module\order\table\OrderTable::query()->select('*');
        \support\Db::table('orders')->get();
        \support\Db::transaction(static fn() => null);

        $localConn = \support\Db::connection();
        $localConn->beginTransaction();
        $localConn->table('orders')->get();

        $injectedConn->beginTransaction();
        $injectedConn->table('orders')->get();
    }
}
PHP;
    $rawWriteViolations = $inspector->inspectCode($rawWriteBypass, 'app/module/order/service/RawWriteService.php', 'module', $requires);
    $rawWriteJoined = implode("\n", $rawWriteViolations);
    expect($rawWriteJoined)
        ->toContain('Direct raw Builder write ->update()')
        ->toContain('Direct raw Builder write ->incrementEach()')
        ->toContain('Direct raw Builder write ->decrementEach()')
        ->toContain('Direct raw Builder write ->updateFrom()')
        ->toContain('Direct raw Builder write ->insert()')
        ->toContain('SELECT * is forbidden')
        ->toContain('Direct support\\Db::table()')
        ->toContain('Direct support\\Db::transaction()')
        ->toContain('Direct Connection::beginTransaction()')
        ->toContain('Direct Connection::table()');

    // 4. Controller touching Table/Db, ORM Model, readonly, echo/exit/superglobals, static Table prop, common->module
    $badController = <<<'PHP'
<?php
namespace app\module\order\controller;

final readonly class OrderController
{
    public function index(): void
    {
        $x = $_GET['id'] ?? null;
        echo (string) $x;
        \app\module\order\table\OrderTable::find(1);
        exit(0);
    }
}
PHP;
    $ctrlViolations = $inspector->inspectCode($badController, 'app/module/order/controller/OrderController.php', 'module', $requires);
    expect(implode("\n", $ctrlViolations))
        ->toContain('Missing declare(strict_types=1)')
        ->toContain('readonly class is forbidden')
        ->toContain('Superglobal $_GET is forbidden')
        ->toContain('echo is forbidden')
        ->toContain('Controller OrderController must not reference DB/Table')
        ->toContain('exit/die is forbidden');

    $badTable = <<<'PHP'
<?php
declare(strict_types=1);
namespace app\module\order\table;

final class OrderTable extends \support\Model
{
    private static array $cache = [];
}
PHP;
    $tableViolations = $inspector->inspectCode($badTable, 'app/module/order/table/OrderTable.php', 'module', $requires);
    expect(implode("\n", $tableViolations))
        ->toContain('Static property is forbidden in *Table class OrderTable')
        ->toContain('Eloquent ORM reference "support\\Model" is forbidden');

    $commonReverse = <<<'PHP'
<?php
declare(strict_types=1);
namespace app\common\http;

final class BadHelper
{
    public function leak(): void
    {
        \app\module\system\api\UserApi::findByIds([1]);
    }
}
PHP;
    $commonViolations = $inspector->inspectCode($commonReverse, 'app/common/http/BadHelper.php', 'common', $requires);
    expect(implode("\n", $commonViolations))
        ->toContain('Shared layer app\\common must not reference module symbol');
});
