<?php

declare(strict_types=1);

use app\command\DbMigrateCommand;
use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\ConflictException;
use app\common\exception\ValidationException;
use app\common\module\ModuleRegistry;
use app\module\system\command\InitDefaultsCommand;
use app\module\system\command\SyncMenusCommand;
use app\module\system\enum\MenuType;
use app\module\system\service\AuthService;
use app\module\system\service\DeptService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\MenuService;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\SystemDefaultsInitializer;
use app\module\system\table\DeptTable;
use app\module\system\table\MenuTable;
use Illuminate\Database\QueryException;
use Phinx\Config\Config as PhinxConfig;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\StringInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Symfony\Component\Console\Tester\CommandTester;
use Webman\Context;

/**
 * 启动一个独立 PHP 子进程并等待其打印 "READY\n" 屏障（确保子进程已完成引导并即将进入目标 InnoDB 锁竞争），
 * 返回进程句柄与读写管道，供主进程在持有事务锁期间观测真实的 InnoDB 行锁阻塞。
 *
 * @return array{proc: resource, stdout: resource, stderr: resource}
 */
function spawnBarrierPhpWorker(string $code): array
{
    $backendDir = dirname(__DIR__, 2);
    $specs = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];

    $proc = proc_open([PHP_BINARY, '-r', $code], $specs, $pipes, $backendDir);
    if (!is_resource($proc)) {
        throw new RuntimeException('Failed to spawn barrier PHP worker');
    }
    fclose($pipes[0]);

    // 阻塞读取第一行 READY 信号，确认子进程已完成 autoload 与 PDO 建连
    $readyLine = fgets($pipes[1]);
    if ($readyLine === false || trim($readyLine) !== 'READY') {
        $err = stream_get_contents($pipes[2]) ?: '';
        proc_close($proc);
        throw new RuntimeException('Barrier worker failed before READY: ' . trim($err));
    }

    return [
        'proc' => $proc,
        'stdout' => $pipes[1],
        'stderr' => $pipes[2],
    ];
}

/**
 * 断言子进程在给定毫秒内仍处于运行态（证明真实发生 InnoDB 锁等待、而非串行提前结束）。
 *
 * @param array{proc: resource, stdout: resource, stderr: resource} $worker
 */
function assertWorkerBlockedOnLock(array $worker, int $waitMs = 250): void
{
    $deadline = microtime(true) + ($waitMs / 1000);
    while (microtime(true) < $deadline) {
        $status = proc_get_status($worker['proc']);
        if (!$status['running']) {
            $out = stream_get_contents($worker['stdout']) ?: '';
            $err = stream_get_contents($worker['stderr']) ?: '';
            throw new RuntimeException(sprintf(
                'Expected worker to remain blocked on InnoDB lock for %dms, but it exited early (exit=%d, out=%s, err=%s).',
                $waitMs,
                $status['exitcode'],
                trim($out),
                trim($err)
            ));
        }
        usleep(20_000);
    }
}

/**
 * 等待阻塞中的子进程在主进程 COMMIT 释放锁后结束，并返回退出码与输出。
 *
 * @param array{proc: resource, stdout: resource, stderr: resource} $worker
 * @return array{exit: int, out: string}
 */
function finishBarrierWorker(array $worker): array
{
    $stdout = stream_get_contents($worker['stdout']) ?: '';
    $stderr = stream_get_contents($worker['stderr']) ?: '';
    fclose($worker['stdout']);
    fclose($worker['stderr']);
    $exit = proc_close($worker['proc']);

    return [
        'exit' => $exit,
        'out' => trim($stdout . "\n" . $stderr),
    ];
}

test('real MySQL + Redis verifies sys_dept generated unique key, 512-byte limit, symmetric status, sync-menus rollback, and /me subtree truncation', function (): void {
    $conn = openRealMySqlTestConnection();
    $redisEnv = openRealRedisTestConnection();
    if ($conn === null || $redisEnv === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 and TEST_REDIS_ENABLED=1 to run real MySQL + Redis org/menu integration tests.');
    }

    $rawRedis = $redisEnv['raw'];
    $prefix = $redisEnv['prefix'];
    $redisConn = $redisEnv['connection'];

    $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn->statement('DROP TABLE IF EXISTS `_bird_org_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_org_phinxlog';
    $phinxConfig = new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php');

    try {
        $migrateCmd = new DbMigrateCommand();
        $migrateCmd->setConfig($phinxConfig);
        expect($migrateCmd->run(new StringInput('-e testing'), new BufferedOutput()))->toBe(0);

        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        $registry = new ModuleRegistry();
        $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');
        $initializer = new SystemDefaultsInitializer($registry);

        // 1. system:init-defaults 建默认根部门 + 全部模块菜单（system 28 + ops 9 = 37），重复执行完全幂等
        $expectedMenus = count($registry->menus());
        expect($expectedMenus)->toBe(37);
        $initCmd = new InitDefaultsCommand($initializer);
        $initTester = new CommandTester($initCmd);
        expect($initTester->execute([]))->toBe(Command::SUCCESS)
            ->and($initTester->getDisplay())->toContain('Root department created')
            ->and($initTester->getDisplay())->toContain("created={$expectedMenus}, updated=0, skipped=0");

        expect($initTester->execute([]))->toBe(Command::SUCCESS)
            ->and($initTester->getDisplay())->toContain('Root department skipped')
            ->and($initTester->getDisplay())->toContain("created=0, updated=0, skipped={$expectedMenus}");

        // 2. 真实 MySQL parent_id_key 生成列 + uk_sys_dept_parent_name 拒绝同名根部门（即使 parent_id IS NULL）
        $now = date('Y-m-d H:i:s');
        expect(static function () use ($conn, $now): void {
            $conn->table('sys_dept')->insert([
                'parent_id' => null,
                'ancestors' => '/',
                'name' => '总公司',
                'sort' => 1,
                'status' => 1,
                'remark' => '',
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        })->toThrow(QueryException::class);

        $deptService = new DeptService();
        expect(static fn() => $deptService->create([
            'name' => '总公司',
            'parent_id' => null,
            'sort' => 1,
            'status' => 1,
            'remark' => '',
        ]))->toThrow(ConflictException::class);

        // 3. 子树移动重算 + 512 字节长度边界 422 + 父子状态对称护栏 409
        $rootRow = DeptTable::listAllOrdered()[0];
        $rootId = (int) $rootRow['id'];
        $rd = $deptService->create(['name' => '研发中心', 'parent_id' => $rootId, 'sort' => 1, 'status' => 1, 'remark' => '']);
        $ops = $deptService->create(['name' => '运维中心', 'parent_id' => $rootId, 'sort' => 2, 'status' => 1, 'remark' => '']);
        $sub = $deptService->create(['name' => '后端团队', 'parent_id' => $rd['id'], 'sort' => 1, 'status' => 1, 'remark' => '']);

        // 存在启用子部门禁止禁用研发中心
        expect(static fn() => $deptService->update($rd['id'], [
            'name' => '研发中心',
            'has_parent_id' => false,
            'parent_id' => null,
            'has_sort' => false,
            'sort' => 0,
            'status' => 0,
            'has_remark' => false,
            'remark' => '',
        ]))->toThrow(ConflictException::class);

        // 移动研发中心至运维中心下：后端团队 ancestors 同步重算
        $deptService->update($rd['id'], [
            'name' => '研发中心',
            'has_parent_id' => true,
            'parent_id' => $ops['id'],
            'has_sort' => false,
            'sort' => 0,
            'status' => 1,
            'has_remark' => false,
            'remark' => '',
        ]);
        expect($deptService->detail($sub['id'])['ancestors'])
            ->toBe('/' . $rootId . '/' . $ops['id'] . '/' . $rd['id'] . '/');

        // 模拟 511 字节深路径节点，创建子节点触发 512 字节上限 422
        $deepId = (int) DeptTable::insertGetId([
            'parent_id' => $rootId,
            'ancestors' => '/' . str_repeat('1/', 255),
            'name' => '极深路径节点',
            'sort' => 99,
            'status' => 1,
            'remark' => '',
            'created_at' => $now,
            'updated_at' => $now,
        ]);
        expect(static fn() => $deptService->create([
            'name' => '超长子部门',
            'parent_id' => $deepId,
            'sort' => 1,
            'status' => 1,
            'remark' => '',
        ]))->toThrow(ValidationException::class);

        // 4. 真实 MySQL 事务下 system:sync-menus 遇手工子节点类型冲突整批回滚
        $sysDir = MenuTable::findByCode('system');
        expect($sysDir)->not->toBeNull();
        $sysDirId = (int) ($sysDir['id'] ?? 0);
        $menuCountBefore = count(MenuTable::listAllOrdered());

        $badRegistry = new ModuleRegistry();
        $badRegistry->loadRawManifests([
            [
                'source' => 'bad/module.php',
                'manifest' => [
                    'name' => 'bad',
                    'layer' => 'core',
                    'requires' => [],
                    'routes' => null,
                    'permissions' => ['bad:item:act'],
                    'listeners' => [],
                    'menus' => [
                        ['code' => 'bad.host', 'parent_code' => null, 'type' => MenuType::MENU->value, 'title' => '宿主页', 'route_path' => '/bad/host'],
                        // 把数据库中下挂子节点的 system 目录强行改成 BUTTON 触发全树校验回滚
                        ['code' => 'system', 'parent_code' => 'bad.host', 'type' => MenuType::BUTTON->value, 'title' => '冲突', 'permission_code' => 'bad:item:act'],
                    ],
                ],
            ],
        ]);
        $syncBadTester = new CommandTester(new SyncMenusCommand(new SystemDefaultsInitializer($badRegistry)));
        expect($syncBadTester->execute([]))->toBe(Command::FAILURE)
            ->and(count(MenuTable::listAllOrdered()))->toBe($menuCountBefore)
            ->and((int) (MenuTable::find($sysDirId)['type'] ?? 0))->toBe(MenuType::DIRECTORY->value);

        // 5. 真实 MySQL + Redis 下的 /me：隐藏系统目录后整棵子树被截断返回空数组 []
        $menuService = new MenuService($registry);
        $menuService->update(new \app\common\auth\AuthContext(1, [], ['all' => true], true), $sysDirId, [
            'parent_id' => null,
            'type' => MenuType::DIRECTORY->value,
            'title' => '系统管理',
            'icon' => 'Settings',
            'sort' => 10,
            'visible' => false,
            'status' => 1,
        ]);

        $superId = (int) $conn->table('sys_user')->insertGetId([
            'username' => 'admin_it',
            'password_hash' => password_hash('AdminPass123!', PASSWORD_DEFAULT),
            'nickname' => '集成超管',
            'dept_id' => $rootId,
            'status' => 1,
            'is_super_admin' => 1,
            'session_version' => 1,
            'remark' => '',
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        $store = new RedisSessionStore($redisConn, 86400, 43200, 900, null, $prefix);
        $authService = new AuthService($store, new LoginRateLimiter($redisConn, null, null, null, $prefix), new EventBus(), $menuService);
        $mePayload = $authService->me(new AuthContext($superId, [], ['all' => true], true));
        expect($mePayload['dept_name'])->toBe('总公司')
            // system 目录被禁用后整棵 system 子树截断，仅保留启用的 ops 目录
            ->and($mePayload['menus'])->toHaveCount(1)
            ->and($mePayload['menus'][0]['code'])->toBe('ops');

        // --reset 恢复 system 目录可见性与启用状态后，/me 立即恢复 system（4 子页）与 ops（3 子页）
        $syncResetTester = new CommandTester(new SyncMenusCommand($initializer));
        expect($syncResetTester->execute(['--reset' => true]))->toBe(Command::SUCCESS);
        $meRestored = $authService->me(new AuthContext($superId, [], ['all' => true], true));
        expect($meRestored['menus'])->toHaveCount(2)
            ->and($meRestored['menus'][0]['code'])->toBe('system')
            ->and($meRestored['menus'][0]['children'])->toHaveCount(4)
            ->and($meRestored['menus'][1]['code'])->toBe('ops')
            ->and($meRestored['menus'][1]['children'])->toHaveCount(3);
    } finally {
        Context::destroy();
        purgeRedisTestPrefix($rawRedis, $prefix);
        $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn->statement('DROP TABLE IF EXISTS `_bird_org_phinxlog`');
    }
})->group('integration');

test('real dual-connection InnoDB lock-overlap concurrency verifies both lock orders for dept cycle prevention and bind-vs-delete zero dangling dept_id', function (): void {
    $conn = openRealMySqlTestConnection();
    if ($conn === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 to run dual-connection MySQL concurrency tests.');
    }

    $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn->statement('DROP TABLE IF EXISTS `_bird_conc_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_conc_phinxlog';
    $phinxConfig = new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php');

    try {
        $migrateCmd = new DbMigrateCommand();
        $migrateCmd->setConfig($phinxConfig);
        expect($migrateCmd->run(new StringInput('-e testing'), new BufferedOutput()))->toBe(0);

        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        $deptService = new DeptService();
        $bootstrap = <<<'PHP'
require 'vendor/autoload.php';
app\common\config\Env::load(getcwd());
$host = app\common\config\Env::string('TEST_DB_HOST', app\common\config\Env::string('DB_HOST', '127.0.0.1'));
$port = app\common\config\Env::int('TEST_DB_PORT', app\common\config\Env::int('DB_PORT', 3306));
$db = app\common\config\Env::string('TEST_DB_DATABASE', 'bird_admin_test');
$user = app\common\config\Env::string('TEST_DB_USERNAME', app\common\config\Env::string('DB_USERNAME', 'root'));
$pass = app\common\config\Env::get('TEST_DB_PASSWORD', app\common\config\Env::get('DB_PASSWORD', '') ?? '') ?? '';
$pdo = new PDO(sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $db), $user, $pass, [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_EMULATE_PREPARES => false,
    \Pdo\Mysql::ATTR_FOUND_ROWS => true,
]);
$c = new Illuminate\Database\MySqlConnection($pdo, $db, '', ['name' => 'mysql']);
$c->setQueryGrammar(new Illuminate\Database\Query\Grammars\MySqlGrammar($c));
$c->setPostProcessor(new Illuminate\Database\Query\Processors\MySqlProcessor());
Webman\Context::set(app\common\database\BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $c);
echo "READY\n";
fflush(STDOUT);
PHP;

        // =========================================================================
        // 场景 A（双向真实锁重叠）：双连接并发部门互移防成环（顺序 1: A->B 先持锁；顺序 2: B->A 先持锁）
        // =========================================================================
        foreach (['a_first', 'b_first'] as $order) {
            $deptA = $deptService->create(['name' => '互移A_' . $order, 'parent_id' => null, 'sort' => 1, 'status' => 1, 'remark' => '']);
            $deptB = $deptService->create(['name' => '互移B_' . $order, 'parent_id' => null, 'sort' => 2, 'status' => 1, 'remark' => '']);
            $firstMoveId = $order === 'a_first' ? $deptA['id'] : $deptB['id'];
            $firstTargetParentId = $order === 'a_first' ? $deptB['id'] : $deptA['id'];
            $secondMoveId = $order === 'a_first' ? $deptB['id'] : $deptA['id'];
            $secondMoveName = $order === 'a_first' ? $deptB['name'] : $deptA['name'];
            $secondTargetParentId = $order === 'a_first' ? $deptA['id'] : $deptB['id'];

            // 连接 1 开启事务并真实持住 sys_dept ORDER BY id ASC FOR UPDATE 排他锁
            $conn->beginTransaction();
            DeptTable::lockAllForUpdate();

            // 在连接 1 持锁未提交期间启动连接 2 执行反方向移动：必须真实阻塞在 InnoDB 排他锁上
            $worker = spawnBarrierPhpWorker($bootstrap . sprintf(
                'try { (new app\module\system\service\DeptService())->update(%d, ["name"=>"%s","has_parent_id"=>true,"parent_id"=>%d,"has_sort"=>false,"sort"=>0,"status"=>1,"has_remark"=>false,"remark"=>""]); echo "OK"; } catch (app\common\exception\ConflictException $e) { echo "409"; }',
                $secondMoveId,
                $secondMoveName,
                $secondTargetParentId
            ));
            assertWorkerBlockedOnLock($worker, 250);

            // 连接 1 完成首个移动并提交释放锁
            DeptTable::updateById($firstMoveId, [
                DeptTable::PARENT_ID => $firstTargetParentId,
                DeptTable::ANCESTORS => '/' . $firstTargetParentId . '/',
                DeptTable::UPDATED_AT => date('Y-m-d H:i:s'),
            ]);
            $conn->commit();

            // 连接 2 立刻被唤醒并读取到最新已提交树结构，判定互移成环并返回 409
            $res = finishBarrierWorker($worker);
            expect($res['exit'])->toBe(0)
                ->and($res['out'])->toBe('409');

            $finalFirst = $deptService->detail($firstMoveId);
            $finalSecond = $deptService->detail($secondMoveId);
            expect($finalFirst['parent_id'])->toBe($firstTargetParentId)
                ->and($finalFirst['ancestors'])->toBe('/' . $firstTargetParentId . '/')
                ->and($finalSecond['parent_id'])->toBeNull()
                ->and($finalSecond['ancestors'])->toBe('/');
        }

        // =========================================================================
        // 场景 B-1（锁竞争顺序 1）：用户绑定先持 sys_dept FOR SHARE -> 部门删除真实阻塞 -> 绑定提交后删除必返 409
        // =========================================================================
        $leafBindFirst = $deptService->create(['name' => '并发先绑后删', 'parent_id' => null, 'sort' => 20, 'status' => 1, 'remark' => '']);
        $conn->beginTransaction();
        $lockedForShare = DeptTable::lockByIdForShare($leafBindFirst['id']);
        expect($lockedForShare)->not->toBeNull();

        $deleteWorker = spawnBarrierPhpWorker($bootstrap . sprintf(
            'try { (new app\module\system\service\DeptService())->delete(%d); echo "DELETED"; } catch (app\common\exception\ConflictException $e) { echo "409"; }',
            $leafBindFirst['id']
        ));
        // 证明删除事务真实阻塞在共享锁上，未提前完成
        assertWorkerBlockedOnLock($deleteWorker, 250);

        $now = date('Y-m-d H:i:s');
        $conn->table('sys_user')->insert([
            'username' => 'bind_first_user',
            'password_hash' => password_hash('StrongPass123!', PASSWORD_DEFAULT),
            'nickname' => '先绑用户',
            'dept_id' => $leafBindFirst['id'],
            'status' => 1,
            'is_super_admin' => 0,
            'session_version' => 1,
            'remark' => '',
            'created_at' => $now,
            'updated_at' => $now,
        ]);
        $conn->commit();

        $delResult = finishBarrierWorker($deleteWorker);
        expect($delResult['exit'])->toBe(0)
            ->and($delResult['out'])->toBe('409')
            ->and($deptService->detail($leafBindFirst['id'])['id'])->toBe($leafBindFirst['id']);

        // =========================================================================
        // 场景 B-2（锁竞争顺序 2）：部门删除先持 sys_dept FOR UPDATE -> 用户绑定真实阻塞 -> 删除提交后绑定必返 422
        // =========================================================================
        $leafDeleteFirst = $deptService->create(['name' => '并发先删后绑', 'parent_id' => null, 'sort' => 21, 'status' => 1, 'remark' => '']);
        $conn->beginTransaction();
        DeptTable::lockAllForUpdate();

        $bindWorker = spawnBarrierPhpWorker($bootstrap . sprintf(
            'try { (new app\module\system\service\UserService())->create(["username"=>"delete_first_user","password"=>"StrongPass123!","nickname"=>"后绑用户","dept_id"=>%d,"email"=>null,"phone"=>null,"remark"=>"","status"=>1]); echo "BOUND"; } catch (app\common\exception\ValidationException $e) { echo "422"; }',
            $leafDeleteFirst['id']
        ));
        // 证明用户绑定事务真实阻塞在排他锁上，未提前读到旧快照写入
        assertWorkerBlockedOnLock($bindWorker, 250);

        DeptTable::deleteById($leafDeleteFirst['id']);
        $conn->commit();

        $bindResult = finishBarrierWorker($bindWorker);
        expect($bindResult['exit'])->toBe(0)
            ->and($bindResult['out'])->toBe('422');

        // 最终数据库全表零悬空 dept_id
        $dangling = $conn->select(
            'SELECT u.id FROM sys_user u LEFT JOIN sys_dept d ON u.dept_id = d.id WHERE u.dept_id IS NOT NULL AND d.id IS NULL'
        );
        expect($dangling)->toBe([]);
    } finally {
        if ($conn->transactionLevel() > 0) {
            $conn->rollBack();
        }
        Context::destroy();
        $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn->statement('DROP TABLE IF EXISTS `_bird_conc_phinxlog`');
    }
})->group('integration');
