<?php

declare(strict_types=1);

use app\command\DbMigrateCommand;
use app\command\DbRollbackCommand;
use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\ForbiddenException;
use app\common\module\ModuleRegistry;
use app\module\system\enum\DataScopeType;
use app\module\system\service\AuthService;
use app\module\system\service\DeptService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\MenuService;
use app\module\system\service\RbacResolver;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\RoleService;
use app\module\system\service\SystemDefaultsInitializer;
use app\module\system\service\UserService;
use app\module\system\table\DeptTable;
use app\module\system\table\MenuTable;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\RoleTable;
use app\module\system\table\UserTable;
use app\module\system\validator\DeptValidator;
use app\module\system\validator\UserValidator;
use Phinx\Config\Config as PhinxConfig;
use Symfony\Component\Console\Input\StringInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Tests\Support\InMemoryRedisConnection;
use Webman\Context;
use Webman\Http\Request;

test('real MySQL + Redis verifies live rbac_version cache invalidation, all 5 DataScope tiers on SQL queries, and anti-escalation guards', function (): void {
    $conn = openRealMySqlTestConnection();
    $redisEnv = openRealRedisTestConnection();
    if ($conn === null || $redisEnv === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 and TEST_REDIS_ENABLED=1 to run real RBAC integration tests.');
    }

    $rawRedis = $redisEnv['raw'];
    $prefix = $redisEnv['prefix'];
    $redisConn = $redisEnv['connection'];

    $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn->statement('DROP TABLE IF EXISTS `_bird_rbac_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_rbac_phinxlog';
    $phinxConfig = new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php');

    try {
        $migrateCmd = new DbMigrateCommand();
        $migrateCmd->setConfig($phinxConfig);
        expect($migrateCmd->run(new StringInput('-e testing'), new BufferedOutput()))->toBe(0);
        $rollback = new DbRollbackCommand();
        $rollback->setConfig($phinxConfig);
        expect($rollback->run(new StringInput('-e testing -t 20261206000001'), new BufferedOutput()))->toBe(0);
        foreach (['sys_role', 'sys_user_role', 'sys_role_menu', 'sys_role_dept', 'sys_rbac_meta'] as $table) {
            expect($conn->getSchemaBuilder()->hasTable($table))->toBeFalse();
        }
        expect($conn->getSchemaBuilder()->hasTable('sys_user'))->toBeTrue();
        $migrateAgain = new DbMigrateCommand();
        $migrateAgain->setConfig($phinxConfig);
        expect($migrateAgain->run(new StringInput('-e testing'), new BufferedOutput()))->toBe(0);
        expect((int) $conn->table('sys_rbac_meta')->where('id', 1)->value('rbac_version'))->toBe(1);


        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        $registry = new ModuleRegistry();
        $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');
        $initializer = new SystemDefaultsInitializer($registry);
        $rootInfo = $initializer->ensureDefaultRootDept('总公司');
        $initializer->syncModuleMenus(false);

        $deptService = new DeptService();
        $roleService = new RoleService();
        $store = new RedisSessionStore($redisConn, 86400, 43200, 900, null, $prefix);
        $userService = new UserService($store, $roleService);
        $authService = new AuthService($store, new LoginRateLimiter($redisConn, null, null, null, $prefix), new EventBus(), new MenuService($registry));
        $authenticator = new RedisTokenAuthenticator($store);

        $rootId = $rootInfo['id'];
        $rd = $deptService->create(['name' => '研发中心', 'parent_id' => $rootId, 'sort' => 1, 'status' => 1, 'remark' => '']);
        $be = $deptService->create(['name' => '后端团队', 'parent_id' => $rd['id'], 'sort' => 1, 'status' => 1, 'remark' => '']);
        $fin = $deptService->create(['name' => '财务中心', 'parent_id' => $rootId, 'sort' => 2, 'status' => 1, 'remark' => '']);

        $menuByCode = [];
        foreach (MenuTable::listAllOrdered() as $row) {
            $menuByCode[(string) $row['code']] = (int) $row['id'];
        }

        $superActor = new AuthContext(1, [], ['all' => true], true);

        // 创建 5 个覆盖全部 5 档数据范围的角色
        $roleAll = $roleService->create($superActor, [
            'code' => 'r_all',
            'name' => '全部数据',
            'data_scope' => DataScopeType::ALL->value,
            'menu_ids' => [$menuByCode['system.users.list'], $menuByCode['system.users.create']],
        ]);
        $roleDeptChild = $roleService->create($superActor, [
            'code' => 'r_dept_child',
            'name' => '本部门及以下',
            'data_scope' => DataScopeType::DEPT_AND_CHILD->value,
            'menu_ids' => [$menuByCode['system.users.list'], $menuByCode['system.users.view'], $menuByCode['system.users.update']],
        ]);
        $roleDeptOnly = $roleService->create($superActor, [
            'code' => 'r_dept_only',
            'name' => '仅本部门',
            'data_scope' => DataScopeType::DEPT_ONLY->value,
            'menu_ids' => [$menuByCode['system.users.list']],
        ]);
        $roleSelf = $roleService->create($superActor, [
            'code' => 'r_self',
            'name' => '仅本人',
            'data_scope' => DataScopeType::SELF->value,
            'menu_ids' => [$menuByCode['system.users.list']],
        ]);
        $roleCustom = $roleService->create($superActor, [
            'code' => 'r_custom',
            'name' => '自定义财务',
            'data_scope' => DataScopeType::CUSTOM->value,
            'menu_ids' => [$menuByCode['system.users.list']],
            'dept_ids' => [$fin['id']],
        ]);

        // 创建分布于不同部门的管理员
        $uRdMgr = $userService->create([
            'username' => 'rd_mgr',
            'password' => 'StrongPass123!',
            'nickname' => '研发主管',
            'dept_id' => $rd['id'],
            'role_ids' => [$roleDeptChild['id']],
            'email' => null,
            'phone' => null,
            'remark' => '',
            'status' => 1,
        ], $superActor);
        $uBe = $userService->create([
            'username' => 'be_dev',
            'password' => 'StrongPass123!',
            'nickname' => '后端开发',
            'dept_id' => $be['id'],
            'role_ids' => [$roleSelf['id']],
            'email' => null,
            'phone' => null,
            'remark' => '',
            'status' => 1,
        ], $superActor);
        $uFin = $userService->create([
            'username' => 'fin_user',
            'password' => 'StrongPass123!',
            'nickname' => '财务专员',
            'dept_id' => $fin['id'],
            'role_ids' => [$roleDeptOnly['id']],
            'email' => null,
            'phone' => null,
            'remark' => '',
            'status' => 1,
        ], $superActor);

        // 1. 研发主管登录 -> 真实 MySQL + Redis 鉴权获得 [rd, be] 范围
        $login = $authService->login('rd_mgr', 'StrongPass123!', '127.0.0.1', 'PestIT');
        $mgrReq = new Request("GET /api/v1/system/users HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$login['access_token']}\r\n\r\n");
        $mgrCtx = $authenticator->authenticate($mgrReq);

        $baseFilter = ['page' => 1, 'page_size' => 20, 'username' => null, 'nickname' => null, 'status' => null, 'sort_by' => 'id', 'sort_dir' => 'asc'];
        $mgrVisible = array_map(static fn(array $u): string => $u['username'], $userService->list($baseFilter, $mgrCtx)['items']);
        expect($mgrVisible)->toBe(['rd_mgr', 'be_dev']);

        // 仅本人角色仅看自己
        $beLogin = $authService->login('be_dev', 'StrongPass123!', '127.0.0.1', 'PestIT');
        $beCtx = $authenticator->authenticate(new Request("GET /api/v1/system/users HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$beLogin['access_token']}\r\n\r\n"));
        expect(array_map(static fn(array $u): string => $u['username'], $userService->list($baseFilter, $beCtx)['items']))
            ->toBe(['be_dev']);

        // 2. 研发主管越权查看财务专员 / 给下属赋 ALL 角色 / 改自己角色均返 403
        expect(static fn() => $userService->detail($uFin['id'], $mgrCtx))->toThrow(ForbiddenException::class);
        expect(static fn() => $userService->update($mgrCtx, $uBe['id'], [
            'nickname' => '后端开发',
            'status' => 1,
            'has_role_ids' => true,
            'role_ids' => [$roleAll['id']],
            'has_email' => false,
            'email' => null,
            'has_phone' => false,
            'phone' => null,
            'has_remark' => false,
            'remark' => '',
        ]))->toThrow(ForbiddenException::class);

        // 3. 在线会话实时生效：超管给研发主管追加 CUSTOM(财务中心) 角色 -> 递增全局 rbac_version，不删 Redis 缓存也不踢下线，下一次鉴权立刻多看见 fin_user！
        $verBefore = RbacMetaTable::currentVersion();
        $userService->update($superActor, $uRdMgr['id'], [
            'nickname' => '研发主管',
            'status' => 1,
            'has_role_ids' => true,
            'role_ids' => [$roleDeptChild['id'], $roleCustom['id']],
            'has_email' => false,
            'email' => null,
            'has_phone' => false,
            'phone' => null,
            'has_remark' => false,
            'remark' => '',
        ]);
        expect(RbacMetaTable::currentVersion())->toBeGreaterThan($verBefore);

        $mgrCtxRefreshed = $authenticator->authenticate($mgrReq);
        $mgrVisibleAfter = array_map(static fn(array $u): string => $u['username'], $userService->list($baseFilter, $mgrCtxRefreshed)['items']);
        expect($mgrVisibleAfter)->toBe(['rd_mgr', 'be_dev', 'fin_user']);

        // 4. 超管把研发主管角色的 system:users.update 权限撤回 -> 毫秒级失效无需重登
        $roleService->update($superActor, $roleDeptChild['id'], [
            'name' => '本部门及以下',
            'data_scope' => DataScopeType::DEPT_AND_CHILD->value,
            'menu_ids' => [$menuByCode['system.users.list']],
            'status' => 1,
        ]);
        $mgrCtxAfterRevoke = $authenticator->authenticate($mgrReq);
        expect($mgrCtxAfterRevoke->hasPermission('system:user:update'))->toBeFalse()
            ->and($mgrCtxAfterRevoke->hasPermission('system:user:list'))->toBeTrue();

        // 每档均独立绑定并验证真实 SQL 列表，包括 CUSTOM 的本人保底。
        $matrix = [
            [$roleAll, ['rd_mgr', 'be_dev', 'fin_user']],
            [$roleDeptChild, ['rd_mgr', 'be_dev']],
            [$roleDeptOnly, ['rd_mgr']],
            [$roleSelf, ['rd_mgr']],
            [$roleCustom, ['rd_mgr', 'fin_user']],
        ];
        foreach ($matrix as [$role, $expected]) {
            $userService->update($superActor, $uRdMgr['id'], UserValidator::validateUpdate([
                'nickname' => '研发主管', 'status' => 1, 'role_ids' => [$role['id']],
            ]));
            $ctx = $authenticator->authenticate($mgrReq);
            expect(array_column($userService->list($baseFilter, $ctx)['items'], 'username'))->toBe($expected);
        }
        $userService->update($superActor, $uRdMgr['id'], UserValidator::validateUpdate([
            'nickname' => '研发主管', 'status' => 1, 'role_ids' => [$roleDeptChild['id']],
        ]));
        $deptService->update($be['id'], DeptValidator::validateUpdate([
            'name' => '后端团队', 'status' => 1, 'parent_id' => $fin['id'],
        ]));
        expect($authenticator->authenticate($mgrReq)->dataScope()['dept_ids'])->toBe([$rd['id']]);
        $deptService->update($be['id'], DeptValidator::validateUpdate([
            'name' => '后端团队', 'status' => 1, 'parent_id' => $rd['id'],
        ]));
        expect($authenticator->authenticate($mgrReq)->dataScope()['dept_ids'])->toBe([$rd['id'], $be['id']]);
        $menuService = new MenuService($registry);
        $parentMenu = $menuService->detail($menuByCode['system']);
        $menuService->update($superActor, $parentMenu['id'], [...$parentMenu, 'status' => 0]);
        expect($authenticator->authenticate($mgrReq)->permissions())->toBe([]);
        $menuService->update($superActor, $parentMenu['id'], [...$parentMenu, 'status' => 1]);
        expect($authenticator->authenticate($mgrReq)->hasPermission('system:user:list'))->toBeTrue();
        $roleService->update($superActor, $roleDeptChild['id'], ['name' => '禁用', 'status' => 0, 'data_scope' => 2]);
        expect($authenticator->authenticate($mgrReq)->dataScope()['self_only'])->toBeTrue();
        $roleService->update($superActor, $roleDeptChild['id'], ['name' => '启用', 'status' => 1, 'data_scope' => 2]);
        expect($authenticator->authenticate($mgrReq)->dataScope()['dept_ids'])->toBe([$rd['id'], $be['id']]);

        // 第二真实连接在载荷组装窗口提交，版本围栏丢弃旧 ALL + 新权限组合。
        $roleService->update($superActor, $roleDeptChild['id'], ['name' => '临时全部', 'data_scope' => 1, 'status' => 1]);
        $writer = openRealMySqlTestConnection('rbac_writer');
        $once = false;
        $stable = (new RbacResolver())->withStableUserContext(
            $uRdMgr['id'],
            static function (array $row, array $ctx) use ($writer, &$once, $roleDeptChild, $menuByCode): array {
                if (!$once) {
                    $once = true;
                    $writer->transaction(static function () use ($writer, $roleDeptChild, $menuByCode): void {
                        $writer->table('sys_role')->where('id', $roleDeptChild['id'])->update(['data_scope' => 4]);
                        $writer->table('sys_role_menu')->where('role_id', $roleDeptChild['id'])->delete();
                        $writer->table('sys_role_menu')->insert(['role_id' => $roleDeptChild['id'], 'menu_id' => $menuByCode['system.roles.list']]);
                        $writer->table('sys_rbac_meta')->where('id', 1)->increment('rbac_version');
                    });
                }

                return $ctx;
            },
            $store,
            1
        );
        expect($stable['permissions'])->toBe(['system:role:list'])
            ->and($stable['data_scope']['self_only'])->toBeTrue()
            ->and($store->getUserContext($uRdMgr['id'])['rbac_version'])->toBe(RbacMetaTable::currentVersion());

    } finally {
        Context::destroy();
        purgeRedisTestPrefix($rawRedis, $prefix);
        $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn->statement('DROP TABLE IF EXISTS `_bird_rbac_phinxlog`');
    }
})->group('integration');

test('real dual-connection InnoDB lock-overlap concurrency guarantees zero dangling references across sys_user_role, sys_role_dept, and sys_role_menu', function (): void {
    $conn = openRealMySqlTestConnection();
    if ($conn === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 to run dual-connection RBAC concurrency tests.');
    }

    $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn->statement('DROP TABLE IF EXISTS `_bird_rbac_conc_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_rbac_conc_phinxlog';
    $phinxConfig = new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php');

    try {
        $migrateCmd = new DbMigrateCommand();
        $migrateCmd->setConfig($phinxConfig);
        expect($migrateCmd->run(new StringInput('-e testing'), new BufferedOutput()))->toBe(0);

        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        $deptService = new DeptService();
        $roleService = new RoleService();
        $superActor = new AuthContext(1, [], ['all' => true], true);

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

        // 1. 绑定角色给用户（FOR SHARE 领先）vs 删除角色（FOR UPDATE 真实阻塞）-> 删除必返 409
        $roleBindFirst = $roleService->create($superActor, ['code' => 'conc_bind_first', 'name' => '并发先绑角', 'data_scope' => 4]);
        $conn->beginTransaction();
        $lockedRole = RoleTable::lockByIdsForShare([$roleBindFirst['id']]);
        expect($lockedRole)->toHaveKey($roleBindFirst['id']);

        $delRoleWorker = spawnBarrierPhpWorker($bootstrap . sprintf(
            '$actor = new app\common\auth\AuthContext(1, [], ["all" => true], true); try { (new app\module\system\service\RoleService())->delete($actor, %d); echo "DELETED"; } catch (app\common\exception\ConflictException $e) { echo "409"; }',
            $roleBindFirst['id']
        ));
        assertWorkerBlockedOnLock($delRoleWorker, 250);

        $now = date('Y-m-d H:i:s');
        $uid = (int) $conn->table('sys_user')->insertGetId([
            'username' => 'conc_role_u1',
            'password_hash' => password_hash('StrongPass123!', PASSWORD_DEFAULT),
            'nickname' => '并发角色用户',
            'dept_id' => null,
            'status' => 1,
            'is_super_admin' => 0,
            'session_version' => 1,
            'remark' => '',
            'created_at' => $now,
            'updated_at' => $now,
        ]);
        $conn->table('sys_user_role')->insert(['user_id' => $uid, 'role_id' => $roleBindFirst['id']]);
        $conn->commit();

        $delRoleRes = finishBarrierWorker($delRoleWorker);
        expect($delRoleRes['exit'])->toBe(0)->and($delRoleRes['out'])->toBe('409');

        // 2. 删除角色（FOR UPDATE 领先）vs 用户绑定该角色（FOR SHARE 真实阻塞）-> 绑定必返 422
        $roleDelFirst = $roleService->create($superActor, ['code' => 'conc_del_first', 'name' => '并发先删角', 'data_scope' => 4]);
        $conn->beginTransaction();
        RoleTable::lockByIdForUpdate($roleDelFirst['id']);

        $bindRoleWorker = spawnBarrierPhpWorker($bootstrap . sprintf(
            '$actor = new app\common\auth\AuthContext(1, [], ["all" => true], true); try { (new app\module\system\service\UserService())->create(["username"=>"conc_role_u2","password"=>"StrongPass123!","nickname"=>"后绑角色","dept_id"=>null,"role_ids"=>[%d],"email"=>null,"phone"=>null,"remark"=>"","status"=>1], $actor); echo "BOUND"; } catch (app\common\exception\ValidationException $e) { echo "422"; }',
            $roleDelFirst['id']
        ));
        assertWorkerBlockedOnLock($bindRoleWorker, 250);

        RoleTable::deleteById($roleDelFirst['id']);
        $conn->commit();

        $bindRoleRes = finishBarrierWorker($bindRoleWorker);
        expect($bindRoleRes['exit'])->toBe(0)->and($bindRoleRes['out'])->toBe('422');

        // 3. 角色绑定自定义部门（sys_dept FOR SHARE 领先）vs 删除部门（sys_dept FOR UPDATE 真实阻塞）-> 删部门必返 409
        $deptTarget = $deptService->create(['name' => '自定义引用部门', 'parent_id' => null, 'sort' => 1, 'status' => 1, 'remark' => '']);
        $roleForDept = $roleService->create($superActor, ['code' => 'conc_dept_ref', 'name' => '部门引用角', 'data_scope' => 4]);

        $conn->beginTransaction();
        DeptTable::lockByIdsForShare([$deptTarget['id']]);

        $delDeptWorker = spawnBarrierPhpWorker($bootstrap . sprintf(
            'try { (new app\module\system\service\DeptService())->delete(%d); echo "DELETED"; } catch (app\common\exception\ConflictException $e) { echo "409"; }',
            $deptTarget['id']
        ));
        assertWorkerBlockedOnLock($delDeptWorker, 250);

        $conn->table('sys_role_dept')->insert(['role_id' => $roleForDept['id'], 'dept_id' => $deptTarget['id']]);
        $conn->commit();

        $delDeptRes = finishBarrierWorker($delDeptWorker);
        expect($delDeptRes['exit'])->toBe(0)->and($delDeptRes['out'])->toBe('409');

        // 4. 角色绑定菜单权限（sys_menu FOR SHARE 领先）vs 删除菜单（sys_menu FOR UPDATE 真实阻塞）-> 删菜单必返 409
        $menuId = (int) MenuTable::insertGetId([
            'parent_id' => null,
            'code' => 'conc.menu.leaf',
            'type' => 2,
            'title' => '并发菜单',
            'icon' => null,
            'route_path' => '/conc/leaf',
            'permission_code' => null,
            'sort' => 1,
            'visible' => 1,
            'status' => 1,
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        $conn->beginTransaction();
        MenuTable::lockAllForShare();

        $delMenuWorker = spawnBarrierPhpWorker($bootstrap . sprintf(
            'try { (new app\module\system\service\MenuService())->delete(new \app\common\auth\AuthContext(1, [], ["all" => true], true), %d); echo "DELETED"; } catch (app\common\exception\ConflictException $e) { echo "409"; }',
            $menuId
        ));
        assertWorkerBlockedOnLock($delMenuWorker, 250);

        $conn->table('sys_role_menu')->insert(['role_id' => $roleForDept['id'], 'menu_id' => $menuId]);
        $conn->commit();

        $delMenuRes = finishBarrierWorker($delMenuWorker);
        expect($delMenuRes['exit'])->toBe(0)->and($delMenuRes['out'])->toBe('409');

        // 删除先提交时，角色新增部门/菜单引用必须在锁释放后返回 422。
        $deleteDept = $deptService->create(['name' => '删除领先部门', 'parent_id' => null, 'sort' => 3, 'status' => 1, 'remark' => '']);
        $conn->beginTransaction();
        DeptTable::lockAllForUpdate();
        $bindDept = spawnBarrierPhpWorker($bootstrap . sprintf(
            '$actor = new app\common\auth\AuthContext(1, [], ["all" => true], true); try { (new app\module\system\service\RoleService())->update($actor, %d, ["name"=>"绑定删除部门","data_scope"=>5,"dept_ids"=>[%d],"status"=>1]); echo "BOUND"; } catch (app\common\exception\ValidationException $e) { echo "422"; }',
            $roleForDept['id'],
            $deleteDept['id']
        ));
        assertWorkerBlockedOnLock($bindDept);
        DeptTable::deleteById($deleteDept['id']);
        $conn->commit();
        $result = finishBarrierWorker($bindDept);
        expect($result['exit'])->toBe(0)->and($result['out'])->toBe('422');

        $deleteMenu = (int) MenuTable::insertGetId([
            'parent_id' => null, 'code' => 'conc.delete.first', 'type' => 2, 'title' => '删除领先菜单',
            'route_path' => '/delete-first', 'permission_code' => null, 'sort' => 2, 'visible' => 1, 'status' => 1,
            'created_at' => $now, 'updated_at' => $now,
        ]);
        $conn->beginTransaction();
        MenuTable::lockAllForUpdate();
        $bindMenu = spawnBarrierPhpWorker($bootstrap . sprintf(
            '$actor = new app\common\auth\AuthContext(1, [], ["all" => true], true); try { (new app\module\system\service\RoleService())->update($actor, %d, ["name"=>"绑定删除菜单","data_scope"=>4,"menu_ids"=>[%d],"status"=>1]); echo "BOUND"; } catch (app\common\exception\ValidationException $e) { echo "422"; }',
            $roleForDept['id'],
            $deleteMenu
        ));
        assertWorkerBlockedOnLock($bindMenu);
        MenuTable::deleteById($deleteMenu);
        $conn->commit();
        $result = finishBarrierWorker($bindMenu);
        expect($result['exit'])->toBe(0)->and($result['out'])->toBe('422');

        $deptA = $deptService->create(['name' => '授权A', 'parent_id' => null, 'sort' => 4, 'status' => 1, 'remark' => '']);
        $deptB = $deptService->create(['name' => '授权B', 'parent_id' => null, 'sort' => 5, 'status' => 1, 'remark' => '']);
        $shared = $roleService->create($superActor, ['code' => 'security_shared', 'name' => '共享', 'data_scope' => 4]);
        $memoryStore = new RedisSessionStore(new InMemoryRedisConnection());
        $userService = new UserService($memoryStore);

        // 用户绑定领先，角色修改等待后必须看到范围外绑定用户。
        $conn->beginTransaction();
        DeptTable::lockAllForShare();
        MenuTable::lockAllForShare();
        RoleTable::lockByIdsForShare([$shared['id']]);
        $roleChange = spawnBarrierPhpWorker($bootstrap . sprintf(
            '$actor = new app\common\auth\AuthContext(999, [], ["dept_ids"=>[%d]], false); try { (new app\module\system\service\RoleService())->update($actor, %d, ["name"=>"越界共享","data_scope"=>3,"status"=>1]); echo "UPDATED"; } catch (app\common\exception\ForbiddenException $e) { echo "403"; }',
            $deptA['id'],
            $shared['id']
        ));
        assertWorkerBlockedOnLock($roleChange);
        $boundUser = $userService->create([
            'username' => 'outside_shared', 'password' => 'StrongPass123!', 'nickname' => '范围外',
            'dept_id' => $deptB['id'], 'role_ids' => [$shared['id']], 'status' => 1,
            'email' => null, 'phone' => null, 'remark' => '',
        ], $superActor);
        $conn->commit();
        $result = finishBarrierWorker($roleChange);
        expect($result['exit'])->toBe(0)->and($result['out'])->toBe('403');

        // 角色修改领先，绑定方等待后必须校验最新角色授权。
        $changing = $roleService->create($superActor, ['code' => 'security_changing', 'name' => '变更', 'data_scope' => 4]);
        $conn->beginTransaction();
        DeptTable::lockAllForShare();
        MenuTable::lockAllForShare();
        RoleTable::lockByIdForUpdate($changing['id']);
        $binding = spawnBarrierPhpWorker($bootstrap . sprintf(
            '$actor = new app\common\auth\AuthContext(999, [], ["dept_ids"=>[%d]], false); try { (new app\module\system\service\UserService())->create(["username"=>"stale_binding","password"=>"StrongPass123!","nickname"=>"过期绑定","dept_id"=>%d,"role_ids"=>[%d],"status"=>1,"email"=>null,"phone"=>null,"remark"=>""], $actor); echo "BOUND"; } catch (app\common\exception\ForbiddenException $e) { echo "403"; }',
            $deptA['id'],
            $deptA['id'],
            $changing['id']
        ));
        assertWorkerBlockedOnLock($binding);
        $roleService->update($superActor, $changing['id'], ['name' => 'B授权', 'data_scope' => 5, 'dept_ids' => [$deptB['id']], 'status' => 1]);
        $conn->commit();
        $result = finishBarrierWorker($binding);
        expect($result['exit'])->toBe(0)->and($result['out'])->toBe('403');

        // reset/kick 与用户移动的两种锁领先方向。
        foreach (['reset', 'kick'] as $operation) {
            $target = $userService->create([
                'username' => 'race_' . $operation, 'password' => 'StrongPass123!', 'nickname' => '移动目标',
                'dept_id' => $deptA['id'], 'status' => 1, 'email' => null, 'phone' => null, 'remark' => '',
            ], $superActor);
            $workerAction = $operation === 'reset'
                ? '$svc->resetPassword($actor, ' . $target['id'] . ', "ChangedPass123!");'
                : '$svc->kick($actor, ' . $target['id'] . ');';
            $conn->beginTransaction();
            DeptTable::lockAllForShare();
            MenuTable::lockAllForShare();
            UserTable::findByIdForUpdate($target['id']);
            $sensitive = spawnBarrierPhpWorker($bootstrap . sprintf(
                '$actor = new app\common\auth\AuthContext(999, [], ["dept_ids"=>[%d]], false); $svc = new app\module\system\service\UserService(new app\module\system\service\RedisSessionStore(new Tests\Support\InMemoryRedisConnection())); try { %s echo "OK"; } catch (app\common\exception\ForbiddenException $e) { echo "403"; }',
                $deptA['id'],
                $workerAction
            ));
            assertWorkerBlockedOnLock($sensitive);
            UserTable::updateById($target['id'], ['dept_id' => $deptB['id']]);
            RbacMetaTable::bumpVersion();
            $conn->commit();
            $result = finishBarrierWorker($sensitive);
            expect($result['exit'])->toBe(0)->and($result['out'])->toBe('403');
            expect((int) $conn->table('sys_user')->where('id', $target['id'])->value('session_version'))->toBe(1);

            $userService->update($superActor, $target['id'], UserValidator::validateUpdate(['nickname' => '移动目标', 'status' => 1, 'dept_id' => $deptA['id']]));
            $conn->beginTransaction();
            DeptTable::lockAllForShare();
            MenuTable::lockAllForShare();
            UserTable::findByIdForUpdate($target['id']);
            $mover = spawnBarrierPhpWorker($bootstrap . sprintf(
                '$actor = new app\common\auth\AuthContext(1, [], ["all"=>true], true); $svc = new app\module\system\service\UserService(new app\module\system\service\RedisSessionStore(new Tests\Support\InMemoryRedisConnection())); $svc->update($actor, %d, app\module\system\validator\UserValidator::validateUpdate(["nickname"=>"已迁移","status"=>1,"dept_id"=>%d])); echo "MOVED";',
                $target['id'],
                $deptB['id']
            ));
            assertWorkerBlockedOnLock($mover);
            $actor = new AuthContext(999, [], ['dept_ids' => [$deptA['id']]], false);
            if ($operation === 'reset') {
                $userService->resetPassword($actor, $target['id'], 'ChangedPass123!');
            } else {
                $userService->kick($actor, $target['id']);
            }
            $conn->commit();
            $result = finishBarrierWorker($mover);
            expect($result['exit'])->toBe(0)->and($result['out'])->toBe('MOVED');
            $latest = $conn->table('sys_user')->where('id', $target['id'])->first();
            expect((int) $latest->dept_id)->toBe($deptB['id'])->and((int) $latest->session_version)->toBe(2);
        }

        // 全表核验 0 悬空引用
        expect($conn->select('SELECT ur.role_id FROM sys_user_role ur LEFT JOIN sys_role r ON ur.role_id = r.id WHERE r.id IS NULL'))->toBe([])
            ->and($conn->select('SELECT rd.dept_id FROM sys_role_dept rd LEFT JOIN sys_dept d ON rd.dept_id = d.id WHERE d.id IS NULL'))->toBe([])
            ->and($conn->select('SELECT rm.menu_id FROM sys_role_menu rm LEFT JOIN sys_menu m ON rm.menu_id = m.id WHERE m.id IS NULL'))->toBe([]);
    } finally {
        if ($conn->transactionLevel() > 0) {
            $conn->rollBack();
        }
        Context::destroy();
        $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn->statement('DROP TABLE IF EXISTS `_bird_rbac_conc_phinxlog`');
    }
})->group('integration');
