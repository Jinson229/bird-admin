<?php

declare(strict_types=1);

use app\command\DbMigrateCommand;
use app\command\DbRollbackCommand;
use app\command\DbStatusCommand;
use app\common\audit\AuditLog;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\Handler;
use app\common\http\JsonResponder;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\OperationAuditMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\module\ModuleRegistry;
use app\module\ops\command\PruneLogsCommand;
use app\module\ops\controller\LoginLogController;
use app\module\ops\controller\OperationLogController;
use app\module\ops\controller\ServerMonitorController;
use app\module\ops\service\LoginLogService;
use app\module\ops\service\OperationLogService;
use app\module\ops\service\ServerMonitorService;
use app\module\ops\table\LoginLogTable;
use app\module\ops\table\OperationLogTable;
use app\module\ops\validator\LoginLogListValidator;
use app\module\ops\validator\OperationLogListValidator;
use app\module\system\controller\AuthController;
use app\module\system\controller\UserController;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\RbacResolver;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\SystemDefaultsInitializer;
use app\module\system\service\UserService;
use Monolog\Logger;
use Phinx\Config\Config as PhinxConfig;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\StringInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Symfony\Component\Console\Tester\CommandTester;
use Webman\App;
use Webman\Config;
use Webman\Context;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\Middleware;
use Webman\Route;
use Webman\Route\Route as RouteObject;

final class OpsIntegrationProbeController
{
    #[AuditLog('集成测试触发500')]
    public function boom(Request $request): Response
    {
        throw new RuntimeException('SQLSTATE[42S02]: secret_internal_table missing');
    }

    #[AuditLog('集成测试超大载荷')]
    public function huge(Request $request): Response
    {
        return JsonResponder::success(['accepted' => true]);
    }
}

test('real MySQL + Redis verifies ops migrations, auth login/fail/logout audit logs, real App::getCallback() 200/403/409/422/500 & >8KB JSON truncation DB persistence, multi-chunk pruning, and live MySQL/Redis server monitor probes', function (): void {
    $conn = openRealMySqlTestConnection();
    $redisEnv = openRealRedisTestConnection();
    if ($conn === null || $redisEnv === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 and TEST_REDIS_ENABLED=1 to run real ops integration tests.');
    }

    $rawRedis = $redisEnv['raw'];
    $prefix = $redisEnv['prefix'];
    $redisConn = $redisEnv['connection'];

    $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn->statement('DROP TABLE IF EXISTS `_bird_ops_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_ops_phinxlog';
    $phinxConfig = new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php');

    $configRef = new ReflectionClass(Config::class);
    $configProp = $configRef->getProperty('config');
    $flatCacheProp = $configRef->getProperty('flatCache');
    /** @var array<string, mixed> $prevAllConfig */
    $prevAllConfig = is_array($configProp->getValue()) ? $configProp->getValue() : [];
    $prevMiddlewareConfig = Config::get('middleware');
    $appRef = new ReflectionClass(App::class);
    $requestClassProp = $appRef->getProperty('requestClass');
    $loggerProp = $appRef->getProperty('logger');
    $prevRequestClass = $requestClassProp->getValue();
    $prevLogger = $loggerProp->getValue();

    try {
        // 1. 验证按模块独立安装 (--module=system -> --module=ops) 与精确卸载回滚 (--module=ops -t 0 不伤 system)
        $migrateSystem = new DbMigrateCommand();
        $migrateSystem->setConfig($phinxConfig);
        expect($migrateSystem->run(new StringInput('-e testing --module=system'), new BufferedOutput()))->toBe(0);
        expect($conn->getSchemaBuilder()->hasTable('sys_user'))->toBeTrue()
            ->and($conn->getSchemaBuilder()->hasTable('ops_login_log'))->toBeFalse()
            ->and($conn->getSchemaBuilder()->hasTable('ops_operation_log'))->toBeFalse();

        $migrateOps = new DbMigrateCommand();
        $migrateOps->setConfig($phinxConfig);
        expect($migrateOps->run(new StringInput('-e testing --module=ops'), new BufferedOutput()))->toBe(0);
        expect($conn->getSchemaBuilder()->hasTable('ops_login_log'))->toBeTrue()
            ->and($conn->getSchemaBuilder()->hasTable('ops_operation_log'))->toBeTrue();

        // 单独卸载回滚 ops 模块（-t 0），且故意复用同一个先跑过全站 bootstrap 的 DbRollbackCommand 对象（P1 回归）
        $reusedRollback = new DbRollbackCommand();
        $reusedRollback->setConfig($phinxConfig);
        $reusedRollback->bootstrap(new StringInput('-e testing'), new BufferedOutput());
        expect($reusedRollback->run(new StringInput('-e testing --module=ops -t 0'), new BufferedOutput()))->toBe(0);
        expect($conn->getSchemaBuilder()->hasTable('ops_login_log'))->toBeFalse()
            ->and($conn->getSchemaBuilder()->hasTable('ops_operation_log'))->toBeFalse()
            ->and($conn->getSchemaBuilder()->hasTable('sys_user'))->toBeTrue()
            ->and($conn->getSchemaBuilder()->hasTable('sys_rbac_meta'))->toBeTrue();

        // 全站一键迁移幂等补装回 ops 表
        $migrateAgain = new DbMigrateCommand();
        $migrateAgain->setConfig($phinxConfig);
        expect($migrateAgain->run(new StringInput('-e testing'), new BufferedOutput()))->toBe(0);
        expect($conn->getSchemaBuilder()->hasTable('ops_login_log'))->toBeTrue()
            ->and($conn->getSchemaBuilder()->hasTable('ops_operation_log'))->toBeTrue();

        // P2 #3 回归：db:status --module=ops 正常返回 0（不误报 system），但出现缺失文件记录时精准返回 CODE_STATUS_MISSING(2)
        $statusCmd = new DbStatusCommand();
        $statusCmd->setConfig($phinxConfig);
        $okStatusOut = new BufferedOutput();
        expect($statusCmd->run(new StringInput('-e testing --module=ops'), $okStatusOut))->toBe(0)
            ->and($okStatusOut->fetch())->not->toContain('MISSING');

        $conn->table('_bird_ops_phinxlog')->insert([
            'version' => 20261207999999,
            'migration_name' => 'MissingOpsGhostMigration',
            'start_time' => '2026-12-07 16:00:00',
            'end_time' => '2026-12-07 16:00:00',
            'breakpoint' => 0,
        ]);
        $missingOut = new BufferedOutput();
        expect($statusCmd->run(new StringInput('-e testing --module=ops'), $missingOut))->toBe(DbStatusCommand::CODE_STATUS_MISSING)
            ->and($missingOut->fetch())->toContain('MISSING MIGRATION FILE');
        $conn->table('_bird_ops_phinxlog')->where('version', 20261207999999)->delete();

        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        // 2. 启动完整模块注册表（system + ops）并装配真实 EventBus 与路由 #[AuditLog] 预解析
        $registry = new ModuleRegistry();
        $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');
        $eventBus = new EventBus();
        $registry->assembleEventBus($eventBus);

        if (Route::getRoutes() === []) {
            Route::load([dirname(__DIR__, 2) . '/config/route.php']);
        }
        if (Route::getByName('ops.login_logs.index') === null) {
            $registry->registerRoutes();
        } else {
            $registry->preloadRegisteredRoutesAuditLogs();
        }

        // 初始化默认部门与全站 37 个模块菜单（含 ops 9 个菜单）
        $initializer = new SystemDefaultsInitializer($registry);
        $rootDept = $initializer->ensureDefaultRootDept('集成测试总部');
        $menuSync = $initializer->syncModuleMenus(false);
        expect($menuSync['created'])->toBe(37);

        $adminId = (int) $conn->table('sys_user')->insertGetId([
            'username' => 'ops_super',
            'password_hash' => password_hash('AdminPass123!', PASSWORD_BCRYPT),
            'nickname' => '集成超管',
            'status' => 1,
            'is_super_admin' => 1,
            'dept_id' => $rootDept['id'],
            'session_version' => 1,
            'created_at' => '2026-12-07 08:00:00',
            'updated_at' => '2026-12-07 08:00:00',
        ]);

        // 普通无写权限账号（用于实测 403 越权操作真实落库 ops_operation_log）
        $conn->table('sys_user')->insertGetId([
            'username' => 'ops_limited',
            'password_hash' => password_hash('LimitPass123!', PASSWORD_BCRYPT),
            'nickname' => '受限用户',
            'status' => 1,
            'is_super_admin' => 0,
            'dept_id' => $rootDept['id'],
            'session_version' => 1,
            'created_at' => '2026-12-07 08:00:00',
            'updated_at' => '2026-12-07 08:00:00',
        ]);

        $sessionStore = new RedisSessionStore($redisConn, 86400, 43200, 900, null, $prefix);
        $rateLimiter = new LoginRateLimiter($redisConn, null, null, null, $prefix);
        $rbacResolver = new RbacResolver();
        $authService = new AuthService($sessionStore, $rateLimiter, $eventBus, null, $rbacResolver);
        $authenticator = new RedisTokenAuthenticator($sessionStore, $rbacResolver);
        $userService = new UserService($sessionStore);

        // 3. 触发真实登录失败 + 登录成功事件 -> 自动非阻断写入 ops_login_log
        try {
            $authService->login('ghost_attacker', 'WrongPass!', '10.9.8.7', 'BadBot/1.0');
        } catch (Throwable) {
        }

        $loginData = $authService->login('ops_super', 'AdminPass123!', '10.1.2.3', 'IntegrationAgent/1.0');
        $token = (string) $loginData['access_token'];
        $limitedLogin = $authService->login('ops_limited', 'LimitPass123!', '10.1.2.4', 'LimitedAgent/1.0');
        $limitedToken = (string) $limitedLogin['access_token'];
        expect($conn->table('ops_login_log')->count())->toBe(3);

        // 4. 通过真实 Webman App::getCallback() 执行 200/403/409/422/500、>8KB JSON 截断与实时探活
        $liveServerMonitor = new ServerMonitorService(
            hrtime(true) - 3_000_000_000,
            dirname(__DIR__, 2),
            null,
            static function () use ($rawRedis): string {
                $pong = $rawRedis->ping();
                if ($pong === false) {
                    throw new RuntimeException('Redis ping failed');
                }
                $info = $rawRedis->info('server');

                return is_array($info) && isset($info['redis_version']) && is_string($info['redis_version'])
                    ? $info['redis_version']
                    : 'redis';
            }
        );

        $auditMw = new OperationAuditMiddleware($registry, $eventBus);
        $authController = new AuthController($authService);
        $userController = new UserController($userService);
        $loginLogController = new LoginLogController(new LoginLogService());
        $opLogController = new OperationLogController(new OperationLogService());
        $serverMonitorController = new ServerMonitorController($liveServerMonitor);

        $customContainer = new class (
            $authenticator,
            $auditMw,
            $authController,
            $userController,
            $loginLogController,
            $opLogController,
            $serverMonitorController
        ) extends \Webman\Container {
            public function __construct(
                private RedisTokenAuthenticator $auth,
                private OperationAuditMiddleware $auditMw,
                private AuthController $authCtrl,
                private UserController $userCtrl,
                private LoginLogController $loginLogCtrl,
                private OperationLogController $opLogCtrl,
                private ServerMonitorController $serverCtrl,
            ) {}

            public function get(string $name): mixed
            {
                return match ($name) {
                    RequestIdMiddleware::class => new RequestIdMiddleware(),
                    AuthMiddleware::class => new AuthMiddleware($this->auth),
                    OperationAuditMiddleware::class => $this->auditMw,
                    PermissionMiddleware::class => new PermissionMiddleware(),
                    default => parent::get($name),
                };
            }

            public function make(string $name, array $constructor = []): mixed
            {
                return match ($name) {
                    Handler::class => new Handler(new Logger('integration'), false),
                    AuthController::class => $this->authCtrl,
                    UserController::class => $this->userCtrl,
                    LoginLogController::class => $this->loginLogCtrl,
                    OperationLogController::class => $this->opLogCtrl,
                    ServerMonitorController::class => $this->serverCtrl,
                    OpsIntegrationProbeController::class => new OpsIntegrationProbeController(),
                    default => parent::make($name, $constructor),
                };
            }
        };

        $requestClassProp->setValue(null, \support\Request::class);
        $loggerProp->setValue(null, new Logger('integration'));
        $nextConfig = $prevAllConfig;
        $nextConfig['container'] = $customContainer;
        $nextConfig['app'] = ['debug' => false, 'controller_reuse' => false];
        $nextConfig['exception'] = ['' => Handler::class];
        $configProp->setValue(null, $nextConfig);
        $flatCacheProp->setValue(null, []);
        Middleware::load([
            '' => [
                RequestIdMiddleware::class,
                AuthMiddleware::class,
                OperationAuditMiddleware::class,
                PermissionMiddleware::class,
            ],
        ]);

        $callRouteObject = static function (RouteObject $route, string $method, string $uri, string $bearerToken, ?array $payload = null, array $routeArgs = []) use ($conn): Response {
            Context::destroy();
            Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);
            /** @var array{0: string, 1: string} $cb */
            $cb = $route->getCallback();
            $callback = App::getCallback('', '', $cb, $routeArgs, true, $route);
            $bodyStr = $payload !== null ? json_encode($payload, JSON_THROW_ON_ERROR) : '';
            $raw = "{$method} {$uri} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$bearerToken}\r\nUser-Agent: LiveIntegration/1.0\r\n";
            if ($bodyStr !== '') {
                $raw .= "Content-Type: application/json\r\nContent-Length: " . strlen($bodyStr) . "\r\n";
            }
            $raw .= "\r\n" . $bodyStr;
            $req = new Request($raw);
            $req->controller = $cb[0];
            $req->action = $cb[1];
            $req->route = $route;

            /** @var Response $res */
            $res = $callback($req);

            return $res;
        };

        $callLive = static function (string $routeName, string $method, string $uri, ?array $payload = null, array $routeArgs = [], ?string $overrideToken = null) use ($token, $callRouteObject): Response {
            $route = Route::getByName($routeName);
            expect($route)->not->toBeNull();

            return $callRouteObject($route, $method, $uri, $overrideToken ?? $token, $payload, $routeArgs);
        };

        // 4a. POST /api/v1/system/users（200）：email/phone/password 全部脱敏且真实落库 ops_operation_log
        $createRes = $callLive('system.users.store', 'POST', '/api/v1/system/users', [
            'username' => 'audited_user',
            'password' => 'UserPass123!',
            'nickname' => '被审计用户',
            'email' => 'secret@example.com',
            'phone' => '13800138000',
            'dept_id' => (string) $rootDept['id'],
        ]);
        expect($createRes->getStatusCode())->toBe(200);
        /** @var array{data: array{id: int|string}} $createdUserBody */
        $createdUserBody = json_decode((string) $createRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);
        $createdUserId = (int) $createdUserBody['data']['id'];

        // 4b. 409 冲突（主业务事务回滚）、403 无权写操作、422 校验失败、500 未预期异常与 >8KB 超大载荷全部真实落库 MySQL！
        $dupRes = $callLive('system.users.store', 'POST', '/api/v1/system/users', [
            'username' => 'audited_user',
            'password' => 'UserPass123!',
            'nickname' => '重复用户',
            'dept_id' => (string) $rootDept['id'],
        ]);
        expect($dupRes->getStatusCode())->toBe(409);

        $forbidRes = $callLive('system.users.store', 'POST', '/api/v1/system/users', [
            'username' => 'blocked_by_403',
            'password' => 'UserPass123!',
        ], [], $limitedToken);
        expect($forbidRes->getStatusCode())->toBe(403);

        $invalidRes = $callLive('system.users.store', 'POST', '/api/v1/system/users', [
            'username' => '',
            'password' => '123',
        ]);
        expect($invalidRes->getStatusCode())->toBe(422);

        $boomRoute = (new RouteObject(['POST'], '/api/v1/ops/_probe_boom', [OpsIntegrationProbeController::class, 'boom']))
            ->name('ops.probe.boom')
            ->setParams(['auth_only' => true]);
        $boomRes = $callRouteObject($boomRoute, 'POST', '/api/v1/ops/_probe_boom', $token, ['note' => 'trigger-500']);
        expect($boomRes->getStatusCode())->toBe(500);

        $hugeRoute = (new RouteObject(['POST'], '/api/v1/ops/_probe_huge', [OpsIntegrationProbeController::class, 'huge']))
            ->name('ops.probe.huge')
            ->setParams(['auth_only' => true]);
        $hugePayload = ['password' => 'HugeSecret999'];
        for ($k = 0; $k < 35; $k++) {
            $hugePayload['blob_' . $k] = str_repeat('汉', 350);
        }
        $hugeRes = $callRouteObject($hugeRoute, 'POST', '/api/v1/ops/_probe_huge', $token, $hugePayload);
        expect($hugeRes->getStatusCode())->toBe(200);

        // 4c. 重置密码（#[AuditLog(recordBody: false)]）不记录请求体
        $resetRes = $callLive(
            'system.users.reset-password',
            'PUT',
            '/api/v1/system/users/' . $createdUserId . '/password',
            [
                'new_password' => 'NewUserPass456!',
                'new_password_confirmation' => 'NewUserPass456!',
            ],
            ['id' => (string) $createdUserId]
        );
        expect($resetRes->getStatusCode())->toBe(200);

        // 4d. 验证操作日志列表（UserApi 批量补齐昵称、不含 request_body）与全部 7 条详情真实 MySQL 落库结果
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);
        $opSvc = new OperationLogService();
        $opList = $opSvc->list(OperationLogListValidator::validateInput([]));
        expect($opList['total'])->toBe(7)
            ->and($opList['items'][0]['nickname'])->toBe('集成超管')
            ->and(array_key_exists('request_body', $opList['items'][0]))->toBeFalse();

        $byKey = [];
        foreach ($opList['items'] as $row) {
            $d = $opSvc->detail((int) $row['id']);
            $byKey[$d['action_label'] . ':' . $d['http_status']] = $d;
        }
        expect((string) $byKey['新建管理员:200']['request_body'])->not->toContain('UserPass123!')
            ->and((string) $byKey['新建管理员:200']['request_body'])->not->toContain('secret@example.com')
            ->and((string) $byKey['新建管理员:200']['request_body'])->not->toContain('13800138000')
            ->and($byKey['新建管理员:409']['http_status'])->toBe(409)
            ->and($byKey['新建管理员:403']['http_status'])->toBe(403)
            ->and($byKey['新建管理员:403']['nickname'])->toBe('受限用户')
            ->and($byKey['新建管理员:422']['http_status'])->toBe(422)
            ->and($byKey['集成测试触发500:500']['error_message'])->toBe('Internal Server Error')
            ->and($byKey['重置管理员密码:200']['request_body'])->toBeNull();

        $storedHugeBody = (string) $byKey['集成测试超大载荷:200']['request_body'];
        expect(strlen($storedHugeBody))->toBeLessThanOrEqual(OperationAuditMiddleware::MAX_PAYLOAD_BYTES)
            ->and($storedHugeBody)->not->toContain('HugeSecret999');
        /** @var array<string, mixed> $decodedHuge */
        $decodedHuge = json_decode($storedHugeBody, true, 512, JSON_THROW_ON_ERROR);
        expect($decodedHuge['_truncated'])->toBeTrue();

        // 5. 真实 MySQL + Redis 服务监控探活（GET /api/v1/ops/server）
        $srvRes = $callLive('ops.server.index', 'GET', '/api/v1/ops/server');
        expect($srvRes->getStatusCode())->toBe(200);
        /** @var array{data: array{dependencies: array{mysql: array<string, mixed>, redis: array<string, mixed>}}} $srvBody */
        $srvBody = json_decode((string) $srvRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);
        expect($srvBody['data']['dependencies']['mysql']['status'])->toBe('ok')
            ->and($srvBody['data']['dependencies']['mysql']['version'])->toBeString()
            ->and($srvBody['data']['dependencies']['redis']['status'])->toBe('ok')
            ->and($srvBody['data']['dependencies']['redis']['version'])->toBeString();

        // 6. 退出登录触发 AdminLoggedOutEvent（不触发操作日志，仅落 ops_login_log 且直接保留事件 username 快照）
        $opCountBeforeLogout = $conn->table('ops_operation_log')->count();
        $logoutRes = $callLive('system.auth.logout', 'POST', '/api/v1/auth/logout');
        expect($logoutRes->getStatusCode())->toBe(200)
            ->and($conn->table('ops_operation_log')->count())->toBe($opCountBeforeLogout)
            ->and($conn->table('ops_login_log')->count())->toBe(4);

        // 7. 实测多批次 chunk=100 真实 MySQL 分块清理（215 条过期记录跨 3 个批次删除，边界新记录完整保留）
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);
        $expiredLoginBatch = [];
        $expiredOpBatch = [];
        for ($n = 1; $n <= 215; $n++) {
            $expiredLoginBatch[] = [
                LoginLogTable::COL_USER_ID => $adminId,
                LoginLogTable::COL_USERNAME => 'ops_super',
                LoginLogTable::COL_ACTION => 'login',
                LoginLogTable::COL_STATUS => 1,
                LoginLogTable::COL_REASON => '',
                LoginLogTable::COL_CLIENT_IP => '127.0.0.1',
                LoginLogTable::COL_USER_AGENT => 'OldUA',
                LoginLogTable::COL_REQUEST_ID => 'old-login-' . $n,
                LoginLogTable::COL_CREATED_AT => '2025-01-01 00:00:00',
            ];
            $expiredOpBatch[] = [
                OperationLogTable::COL_USER_ID => $adminId,
                OperationLogTable::COL_USERNAME => 'ops_super',
                OperationLogTable::COL_METHOD => 'DELETE',
                OperationLogTable::COL_PATH => '/api/v1/system/users/9',
                OperationLogTable::COL_ACTION_LABEL => '删除管理员',
                OperationLogTable::COL_HTTP_STATUS => 200,
                OperationLogTable::COL_RESPONSE_CODE => 0,
                OperationLogTable::COL_ERROR_MESSAGE => '',
                OperationLogTable::COL_DURATION_MS => 5,
                OperationLogTable::COL_CLIENT_IP => '127.0.0.1',
                OperationLogTable::COL_USER_AGENT => 'OldUA',
                OperationLogTable::COL_REQUEST_ID => 'old-op-' . $n,
                OperationLogTable::COL_CREATED_AT => '2025-01-01 00:00:00',
            ];
        }
        $conn->table('ops_login_log')->insert($expiredLoginBatch);
        $conn->table('ops_operation_log')->insert($expiredOpBatch);

        $pruneTester = new CommandTester(new PruneLogsCommand());
        expect($pruneTester->execute(['--days' => '90', '--dry-run' => true]))->toBe(Command::SUCCESS)
            ->and($pruneTester->getDisplay())->toContain('login_logs=215 operation_logs=215');

        expect($pruneTester->execute(['--days' => '90', '--chunk' => '100', '--type' => 'all']))->toBe(Command::SUCCESS)
            ->and($pruneTester->getDisplay())->toContain('login_logs=215 operation_logs=215')
            ->and($conn->table('ops_login_log')->count())->toBe(4)
            ->and($conn->table('ops_operation_log')->count())->toBe(7);

        // 验证 LoginLogService 跨模块昵称装配
        $loginSvc = new LoginLogService();
        $loginPage = $loginSvc->list(LoginLogListValidator::validateInput(['action' => 'logout']));
        expect($loginPage['total'])->toBe(1)
            ->and($loginPage['items'][0]['username'])->toBe('ops_super')
            ->and($loginPage['items'][0]['nickname'])->toBe('集成超管');
    } finally {
        $requestClassProp->setValue(null, $prevRequestClass);
        $loggerProp->setValue(null, $prevLogger);
        $configProp->setValue(null, $prevAllConfig);
        $flatCacheProp->setValue(null, []);
        if (is_array($prevMiddlewareConfig)) {
            Middleware::load($prevMiddlewareConfig);
        } else {
            Middleware::load([]);
        }
        Context::destroy();

        $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn->statement('DROP TABLE IF EXISTS `_bird_ops_phinxlog`');
        $keys = $rawRedis->keys($prefix . '*');
        if (is_array($keys) && $keys !== []) {
            $rawRedis->del($keys);
        }
    }
})->group('integration');
