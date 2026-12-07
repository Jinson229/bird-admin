<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\common\module\ModuleRegistry;
use app\module\system\command\InitDefaultsCommand;
use app\module\system\command\SyncMenusCommand;
use app\module\system\enum\MenuType;
use app\module\system\service\SystemDefaultsInitializer;
use Symfony\Component\Console\Application;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

function withDefaultsTestConn(callable $fn): void
{
    $conn = new InMemoryUserConnection('mysql');
    Context::destroy();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    try {
        $fn($conn);
    } finally {
        Context::destroy();
    }
}

test('php webman list discovers system:sync-menus and system:init-defaults registered by system module', function (): void {
    $output = [];
    $exitCode = 0;
    exec(
        sprintf('%s %s list --no-ansi 2>&1', escapeshellarg(PHP_BINARY), escapeshellarg(dirname(__DIR__, 3) . '/webman')),
        $output,
        $exitCode
    );
    $joined = implode("\n", $output);

    expect($exitCode)->toBe(0)
        ->and($joined)->toContain('system:sync-menus')
        ->and($joined)->toContain('system:init-defaults')
        ->and($joined)->toContain('system:init-admin');
});

test('system:init-defaults and system:sync-menus perform idempotent creation, preserve display meta, restore deleted codes, and support --reset', function (): void {
    withDefaultsTestConn(static function (InMemoryUserConnection $conn): void {
        $registry = new ModuleRegistry();
        $registry->loadFromDirectory(dirname(__DIR__, 3) . '/app/module');
        $initializer = new SystemDefaultsInitializer($registry);

        $app = new Application();
        $initCmd = new InitDefaultsCommand($initializer);
        $syncCmd = new SyncMenusCommand($initializer);
        $app->addCommand($initCmd);
        $app->addCommand($syncCmd);

        // 1. 首次执行 system:init-defaults：创建默认根部门 + 全部已注册模块菜单（system 28 + ops 9 = 37）
        $expectedMenuCount = count($registry->menus());
        expect($expectedMenuCount)->toBe(37);
        $initTester = new CommandTester($initCmd);
        expect($initTester->execute(['--root-dept' => '示例总部']))->toBe(Command::SUCCESS)
            ->and($initTester->getDisplay())->toContain('Root department created')
            ->and($initTester->getDisplay())->toContain("created={$expectedMenuCount}, updated=0, skipped=0")
            ->and($conn->depts)->toHaveCount(1)
            ->and($conn->menus)->toHaveCount($expectedMenuCount);

        // 2. 再次执行 system:init-defaults 幂等跳过根部门与菜单
        expect($initTester->execute([]))->toBe(Command::SUCCESS)
            ->and($initTester->getDisplay())->toContain('Root department skipped')
            ->and($initTester->getDisplay())->toContain("created=0, updated=0, skipped={$expectedMenuCount}");

        // 3. 模拟运维修改标题/图标/排序/显隐/禁用状态，并删除一个叶子按钮；同时模拟代码升级调整 route_path
        $usersPageId = null;
        $deleteBtnId = null;
        foreach ($conn->menus as $id => $row) {
            if ($row['code'] === 'system.users') {
                $usersPageId = $id;
            }
            if ($row['code'] === 'system.users.delete') {
                $deleteBtnId = $id;
            }
        }
        expect($usersPageId)->not->toBeNull()->and($deleteBtnId)->not->toBeNull();
        if ($usersPageId === null || $deleteBtnId === null) {
            return;
        }

        $conn->menus[$usersPageId]['title'] = '员工账号定制名';
        $conn->menus[$usersPageId]['icon'] = 'Shield';
        $conn->menus[$usersPageId]['sort'] = 99;
        $conn->menus[$usersPageId]['visible'] = 0;
        $conn->menus[$usersPageId]['status'] = 0;
        $conn->menus[$usersPageId]['route_path'] = '/old/users'; // 模拟技术路径过时
        unset($conn->menus[$deleteBtnId]); // 模拟误删叶子按钮

        // 4. 默认运行 system:sync-menus：重建已删按钮、仅修回技术字段 route_path、保留全部定制展示属性
        $expectedSkipped = $expectedMenuCount - 2;
        $syncTester = new CommandTester($syncCmd);
        expect($syncTester->execute([]))->toBe(Command::SUCCESS)
            ->and($syncTester->getDisplay())->toContain("created=1, updated=1, skipped={$expectedSkipped}")
            ->and($conn->menus[$usersPageId]['title'])->toBe('员工账号定制名')
            ->and($conn->menus[$usersPageId]['icon'])->toBe('Shield')
            ->and($conn->menus[$usersPageId]['sort'])->toBe(99)
            ->and($conn->menus[$usersPageId]['visible'])->toBe(0)
            ->and($conn->menus[$usersPageId]['status'])->toBe(0)
            ->and($conn->menus[$usersPageId]['route_path'])->toBe('/system/users')
            ->and($conn->menus)->toHaveCount($expectedMenuCount);

        // 5. 执行 system:sync-menus --reset：重置展示属性、层级及 status = 1 回模块清单默认值
        expect($syncTester->execute(['--reset' => true]))->toBe(Command::SUCCESS)
            ->and($conn->menus[$usersPageId]['title'])->toBe('管理员管理')
            ->and($conn->menus[$usersPageId]['icon'])->toBe('Users')
            ->and($conn->menus[$usersPageId]['sort'])->toBe(10)
            ->and((int) $conn->menus[$usersPageId]['visible'])->toBe(1)
            ->and((int) $conn->menus[$usersPageId]['status'])->toBe(1);
    });
});

test('system:sync-menus rolls back the entire transaction and returns non-zero when synced type conflicts with manual child nodes', function (): void {
    withDefaultsTestConn(static function (InMemoryUserConnection $conn): void {
        // 预先在数据库中构造一个目录（id=1, code='demo.node'）以及一个运维手工挂载的子页面（id=2）
        $dirId = $conn->seedMenu([
            'id' => 1,
            'parent_id' => null,
            'code' => 'demo.node',
            'type' => MenuType::DIRECTORY->value,
            'title' => '原目录',
        ]);
        $conn->seedMenu([
            'id' => 2,
            'parent_id' => $dirId,
            'code' => 'manual.child',
            'type' => MenuType::MENU->value,
            'title' => '手工子页',
            'route_path' => '/manual/child',
        ]);

        // 模块新版本把 demo.node 改成了 BUTTON（挂到新页面 demo.page 下），同步时必须因手工子节点违例整批回滚！
        $registry = new ModuleRegistry();
        $registry->loadRawManifests([
            [
                'source' => 'demo/module.php',
                'manifest' => [
                    'name' => 'demo',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => ['demo:item:act'],
                    'listeners' => [],
                    'menus' => [
                        [
                            'code' => 'demo.page',
                            'parent_code' => null,
                            'type' => MenuType::MENU->value,
                            'title' => '新页面',
                            'route_path' => '/demo/page',
                        ],
                        [
                            'code' => 'demo.node',
                            'parent_code' => 'demo.page',
                            'type' => MenuType::BUTTON->value,
                            'title' => '变按钮',
                            'permission_code' => 'demo:item:act',
                        ],
                    ],
                ],
            ],
        ]);

        $syncCmd = new SyncMenusCommand(new SystemDefaultsInitializer($registry));
        $tester = new CommandTester($syncCmd);

        expect($tester->execute([]))->toBe(Command::FAILURE)
            ->and($tester->getDisplay())->toContain('rolled back due to conflict')
            // 事务完整回滚：新增的 demo.page 不得残留，原 demo.node 类型仍保持 DIRECTORY(1)
            ->and($conn->menus)->toHaveCount(2)
            ->and((int) $conn->menus[$dirId]['type'])->toBe(MenuType::DIRECTORY->value);
    });
});
