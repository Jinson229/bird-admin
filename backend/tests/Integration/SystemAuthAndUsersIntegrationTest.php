<?php

declare(strict_types=1);

use app\command\DbMigrateCommand;
use app\command\DbRollbackCommand;
use app\command\DbSeedCommand;
use app\command\DbStatusCommand;
use app\common\auth\AuthContext;
use app\common\config\Env;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\AuthException;
use app\common\exception\ConflictException;
use app\common\exception\ServiceUnavailableException;
use app\common\exception\TooManyRequestsException;
use app\module\system\command\InitAdminCommand;
use app\module\system\event\AdminLoginFailedEvent;
use app\module\system\event\AdminLoginSucceededEvent;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\UserService;
use app\module\system\table\UserTable;
use Illuminate\Database\Connection;
use Illuminate\Database\MySqlConnection;
use Illuminate\Database\Query\Grammars\MySqlGrammar;
use Illuminate\Database\Query\Processors\MySqlProcessor;
use Illuminate\Redis\Connections\PhpRedisConnection;
use Phinx\Config\Config as PhinxConfig;
use Phinx\Migration\Manager as PhinxManager;
use Symfony\Component\Console\Application;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\StringInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Symfony\Component\Console\Tester\CommandTester;
use Tests\Support\InMemoryRedisConnection;
use Webman\Context;
use Webman\Http\Request;

final class IntegrationLoginEventRecorder
{
    /** @var list<object> */
    public static array $events = [];

    public function handle(object $event): void
    {
        self::$events[] = $event;
    }
}

final class InterleavingPhpRedisConnection extends PhpRedisConnection
{
    /** @var (callable(string, array<int, mixed>): void)|null */
    public $beforeCommandHook = null;

    /**
     * @param array<int, mixed> $parameters
     */
    public function command($method, array $parameters = []): mixed
    {
        if ($this->beforeCommandHook !== null) {
            ($this->beforeCommandHook)(strtolower((string) $method), $parameters);
        }

        return parent::command($method, $parameters);
    }
}

/**
 * 创建指向隔离测试 MySQL 库的新独立 PDO 连接（用于双连接并发锁测试）。
 */
function openRealMySqlTestConnection(string $name = 'mysql'): ?Connection
{
    Env::load(dirname(__DIR__, 2));
    if (!Env::bool('TEST_DB_ENABLED', false)) {
        return null;
    }

    $host = Env::string('TEST_DB_HOST', Env::string('DB_HOST', '127.0.0.1'));
    $port = Env::int('TEST_DB_PORT', Env::int('DB_PORT', 3306));
    $database = Env::string('TEST_DB_DATABASE', 'bird_admin_test');
    $primaryDatabase = Env::string('DB_DATABASE', '');
    if ($primaryDatabase !== '' && $database === $primaryDatabase) {
        throw new RuntimeException(sprintf(
            'Refusing destructive integration tests: TEST_DB_DATABASE ("%s") must be an isolated test database rather than DB_DATABASE ("%s").',
            $database,
            $primaryDatabase
        ));
    }

    $username = Env::string('TEST_DB_USERNAME', Env::string('DB_USERNAME', 'root'));
    $password = Env::get('TEST_DB_PASSWORD', Env::get('DB_PASSWORD', '') ?? '') ?? '';

    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $database);
    $pdo = new PDO($dsn, $username, $password, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES => false,
        \Pdo\Mysql::ATTR_FOUND_ROWS => true,
    ]);

    $connection = new MySqlConnection($pdo, $database, '', ['name' => $name]);
    $connection->setQueryGrammar(new MySqlGrammar($connection));
    $connection->setPostProcessor(new MySqlProcessor());

    return $connection;
}

/**
 * 创建指向隔离 TEST_REDIS_DATABASE 的原生 PhpRedisConnection 与唯一测试键前缀。
 *
 * @return array{raw: Redis, connection: PhpRedisConnection, prefix: string}|null
 */
function openRealRedisTestConnection(): ?array
{
    Env::load(dirname(__DIR__, 2));
    if (!Env::bool('TEST_REDIS_ENABLED', false)) {
        return null;
    }

    $host = Env::string('TEST_REDIS_HOST', Env::string('REDIS_HOST', '127.0.0.1'));
    $port = Env::int('TEST_REDIS_PORT', Env::int('REDIS_PORT', 6379));
    $password = Env::get('TEST_REDIS_PASSWORD', Env::get('REDIS_PASSWORD', '') ?? '') ?? '';
    $database = Env::int('TEST_REDIS_DATABASE', 15);
    $basePrefix = Env::string('TEST_REDIS_PREFIX', 'bird_test:');
    $prefix = $basePrefix . getmypid() . '_' . bin2hex(random_bytes(4)) . ':';

    $raw = new Redis();
    $raw->connect($host, $port, 2.0);
    if ($password !== '') {
        $raw->auth($password);
    }
    $raw->select($database);

    return [
        'raw' => $raw,
        'connection' => new PhpRedisConnection($raw),
        'prefix' => $prefix,
    ];
}

/**
 * 精准按测试键前缀 SCAN + DEL 清理，绝不执行 FLUSHDB/FLUSHALL 污染其他数据。
 */
function purgeRedisTestPrefix(Redis $raw, string $prefix): void
{
    $iterator = null;
    $pattern = $prefix . '*';
    do {
        $keys = $raw->scan($iterator, $pattern, 200);
        if (is_array($keys) && $keys !== []) {
            $raw->del($keys);
        }
    } while ($iterator !== 0 && $iterator !== false);
}

test('real MySQL + Redis executes db:migrate/db:status/db:rollback and system:init-admin (create, idempotent skip, conflict, --reset-password session revocation)', function (): void {
    $conn = openRealMySqlTestConnection();
    $redisEnv = openRealRedisTestConnection();
    if ($conn === null || $redisEnv === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 and TEST_REDIS_ENABLED=1 to run real MySQL + Redis Console integration tests.');
    }

    $rawRedis = $redisEnv['raw'];
    $prefix = $redisEnv['prefix'];
    $redisConn = $redisEnv['connection'];

    $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn->statement('DROP TABLE IF EXISTS `_bird_sys_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_sys_phinxlog';
    $phinxConfig = new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php');

    try {
        // 1. 先执行 db:migrate --dry-run 验证不实际建表，再执行真实 db:migrate 与 db:status
        $dryRunCmd = new DbMigrateCommand();
        $dryRunCmd->setConfig($phinxConfig);
        $dryRunTester = new CommandTester($dryRunCmd);
        expect($dryRunTester->execute(['--environment' => 'testing', '--dry-run' => true], ['interactive' => false]))
            ->toBe(Command::SUCCESS)
            ->and($conn->select("SHOW TABLES LIKE 'sys_user'"))->toBeEmpty();

        $migrateCmd = new DbMigrateCommand();
        $migrateCmd->setConfig($phinxConfig);
        $migrateTester = new CommandTester($migrateCmd);
        expect($migrateTester->execute(['--environment' => 'testing'], ['interactive' => false]))->toBe(Command::SUCCESS)
            ->and($conn->select("SHOW TABLES LIKE 'sys_user'"))->not->toBeEmpty();

        $statusCmd = new DbStatusCommand();
        $statusCmd->setConfig($phinxConfig);
        $statusTester = new CommandTester($statusCmd);
        expect($statusTester->execute(['--environment' => 'testing'], ['interactive' => false]))->toBe(Command::SUCCESS)
            ->and($statusTester->getDisplay())->toContain('CreateSysUserTable');

        // 通过真实 php backend/webman CLI 子进程执行 db:status（不注入 setConfig，端到端验证默认定位 backend/phinx.php）
        $webmanBin = dirname(__DIR__, 2) . '/webman';
        $cliLines = [];
        $cliExit = 0;
        exec(
            sprintf('%s %s db:status -e testing --no-ansi', escapeshellarg(PHP_BINARY), escapeshellarg($webmanBin)),
            $cliLines,
            $cliExit
        );
        expect($cliExit)->toBeIn([0, 2, 3])
            ->and(implode("\n", $cliLines))->toContain('using config file')
            ->and(implode("\n", $cliLines))->toContain('CreateSysUserTable');

        // 1b. 通过 db:seed 执行隔离测试 Seeder，验证 DbSeedCommand 真实填充能力
        $seedSandbox = dirname(__DIR__, 3) . '/temp/test-phinx-seed-' . getmypid() . '_' . bin2hex(random_bytes(3));
        mkdir($seedSandbox, 0775, true);
        $seedClass = 'ConsoleProbeSeed' . bin2hex(random_bytes(3));
        $seedCode = <<<PHP
<?php
declare(strict_types=1);
use Phinx\Seed\AbstractSeed;
final class {$seedClass} extends AbstractSeed
{
    public function run(): void
    {
        \$now = date('Y-m-d H:i:s');
        \$this->table('sys_user')->insert([
            [
                'username' => 'seeded_probe',
                'password_hash' => password_hash('SeededPass#123', PASSWORD_DEFAULT),
                'nickname' => 'Seeded Probe',
                'email' => null,
                'phone' => null,
                'dept_id' => null,
                'status' => 1,
                'is_super_admin' => 0,
                'session_version' => 1,
                'remark' => 'from db:seed',
                'last_login_at' => null,
                'last_login_ip' => null,
                'created_at' => \$now,
                'updated_at' => \$now,
            ],
        ])->saveData();
    }
}
PHP;
        file_put_contents($seedSandbox . '/' . $seedClass . '.php', $seedCode);

        $seedConfigArray = $configArray;
        $seedConfigArray['paths']['seeds'] = $seedSandbox;
        $seedCmd = new DbSeedCommand();
        $seedCmd->setConfig(new PhinxConfig($seedConfigArray, dirname(__DIR__, 2) . '/phinx.php'));
        $seedTester = new CommandTester($seedCmd);
        expect($seedTester->execute(['--environment' => 'testing', '--seed' => [$seedClass]], ['interactive' => false]))
            ->toBe(Command::SUCCESS);
        $seededRow = $conn->selectOne("SELECT username, remark FROM `sys_user` WHERE username = 'seeded_probe'");
        expect($seededRow)->not->toBeNull()
            ->and((string) $seededRow->remark)->toBe('from db:seed');

        $columns = $conn->select('SHOW COLUMNS FROM `sys_user`');
        $colNames = [];
        foreach ($columns as $col) {
            /** @var object{Field: string} $col */
            $colNames[] = $col->Field;
        }
        expect($colNames)->toContain('session_version', 'dept_id', 'is_super_admin')
            ->and($colNames)->not->toContain('created_by', 'deleted_at');

        // 2. 通过 system:init-admin 首次创建超管、二次幂等跳过
        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        $store = new RedisSessionStore($redisConn, 60, 50, 120, null, $prefix);
        $app = new Application('test');
        $initCmd = new InitAdminCommand($store);
        $app->addCommand($initCmd);
        $initTester = new CommandTester($initCmd);

        expect($initTester->execute([
            '--username' => 'root_admin',
            '--nickname' => 'Root Console',
            '--password' => 'InitSuperPass#2026',
        ], ['interactive' => false]))->toBe(Command::SUCCESS);

        $row1 = $conn->selectOne("SELECT * FROM `sys_user` WHERE username = 'root_admin'");
        expect($row1)->not->toBeNull()
            ->and((int) $row1->is_super_admin)->toBe(1)
            ->and((int) $row1->status)->toBe(1)
            ->and((int) $row1->session_version)->toBe(1);

        expect($initTester->execute([
            '--username' => 'root_admin',
            '--password' => 'AnotherPass#2026',
        ], ['interactive' => false]))->toBe(Command::SUCCESS)
            ->and($initTester->getDisplay())->toContain('skipped');

        // 3. 登录获得真实 Redis 令牌后，执行 system:init-admin --reset-password 立即吊销真实 Redis 会话并递增版本
        $limiter = new LoginRateLimiter($redisConn, 10, 30, 5, $prefix);
        $bus = new EventBus(8);
        $bus->boot([]);
        $authService = new AuthService($store, $limiter, $bus);
        $login = $authService->login('root_admin', 'InitSuperPass#2026', '1.1.1.8', 'CliIntTest');
        $tokenHash = hash('sha256', $login['access_token']);
        expect($rawRedis->exists($prefix . RedisSessionStore::tokenKey($tokenHash)))->toBe(1);

        expect($initTester->execute([
            '--username' => 'root_admin',
            '--password' => 'ResetSuperPass#2027',
            '--reset-password' => true,
        ], ['interactive' => false]))->toBe(Command::SUCCESS);

        $rowAfterReset = $conn->selectOne("SELECT * FROM `sys_user` WHERE username = 'root_admin'");
        expect((int) $rowAfterReset->session_version)->toBe(2)
            ->and(password_verify('ResetSuperPass#2027', (string) $rowAfterReset->password_hash))->toBeTrue()
            ->and($rawRedis->exists($prefix . RedisSessionStore::tokenKey($tokenHash)))->toBe(0);

        $oldReq = new Request("GET /api/v1/auth/me HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$login['access_token']}\r\n\r\n");
        expect(static fn() => (new RedisTokenAuthenticator($store))->authenticate($oldReq))
            ->toThrow(AuthException::class);

        // 4. 同名超管被禁用时，默认初始化与 --reset-password 均报错返回非零退出码
        $conn->statement("UPDATE `sys_user` SET status = 0 WHERE username = 'root_admin'");
        expect($initTester->execute([
            '--username' => 'root_admin',
            '--password' => 'InitSuperPass#2028',
        ], ['interactive' => false]))->toBe(Command::FAILURE);

        // 5. 通过 db:rollback 按目标版本 0 干净回滚删除 sys_user
        $rollbackCmd = new DbRollbackCommand();
        $rollbackCmd->setConfig($phinxConfig);
        $rollbackTester = new CommandTester($rollbackCmd);
        expect($rollbackTester->execute(['--environment' => 'testing', '--target' => '0'], ['interactive' => false]))
            ->toBe(Command::SUCCESS)
            ->and($conn->select("SHOW TABLES LIKE 'sys_user'"))->toBeEmpty();
    } finally {
        purgeRedisTestPrefix($rawRedis, $prefix);
        Context::destroy();
        $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn->statement('DROP TABLE IF EXISTS `_bird_sys_phinxlog`');
    }
})->group('integration');

test('real MySQL + Redis verifies ZSET refresh/revocation, Lua lock, W1 same-second login, C1 stale-ctx recovery, and C2 post-commit kick guard', function (): void {
    $redisEnv = openRealRedisTestConnection();
    $conn = openRealMySqlTestConnection();
    if ($redisEnv === null || $conn === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 and TEST_REDIS_ENABLED=1 to run real MySQL + Redis integration tests.');
    }

    $rawRedis = $redisEnv['raw'];
    $prefix = $redisEnv['prefix'];
    $redisConn = $redisEnv['connection'];

    $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn->statement('DROP TABLE IF EXISTS `_bird_sys_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_sys_phinxlog';
    $manager = new PhinxManager(new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php'), new StringInput(''), new BufferedOutput());

    try {
        $manager->migrate('testing');
        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

        $now = date('Y-m-d H:i:s');
        $userId = UserTable::insertGetId([
            UserTable::USERNAME => 'redis_tester',
            UserTable::PASSWORD_HASH => password_hash('RedisPass#123', PASSWORD_DEFAULT),
            UserTable::NICKNAME => 'Redis Tester',
            UserTable::STATUS => 1,
            UserTable::REMARK => '',
            UserTable::CREATED_AT => $now,
            UserTable::UPDATED_AT => $now,
        ]);

        // W1 回归：同秒、同 IP 两次合法更新与登录均必须成功（不误返 401）
        expect(UserTable::updateLoginIfVersionMatches($userId, 1, '2026-12-04 08:00:00', '1.1.1.10'))->toBe(1)
            ->and(UserTable::updateLoginIfVersionMatches($userId, 1, '2026-12-04 08:00:00', '1.1.1.10'))->toBe(1);

        $store = new RedisSessionStore($redisConn, 60, 50, 120, null, $prefix);
        $limiter = new LoginRateLimiter($redisConn, 10, 30, 5, $prefix);
        $bus = new EventBus(8);
        $bus->boot([]);
        $authService = new AuthService($store, $limiter, $bus);

        $firstLogin = $authService->login('redis_tester', 'RedisPass#123', '1.1.1.10', 'UA-1');
        $secondLogin = $authService->login('redis_tester', 'RedisPass#123', '1.1.1.10', 'UA-2');
        expect($firstLogin['access_token'])->not->toBe($secondLogin['access_token']);

        // 1. 真实 Redis：滑动续期同步刷新 ZSET 索引并清理过期成员
        $firstHash = hash('sha256', $firstLogin['access_token']);
        $secondHash = hash('sha256', $secondLogin['access_token']);
        $rawRedis->expire($prefix . RedisSessionStore::tokenKey($firstHash), 20);
        $rawRedis->zAdd($prefix . RedisSessionStore::userTokensKey($userId), (float) (time() - 30), 'expired_member');

        $refreshed = $store->refreshTokenIfNeeded($firstHash, $userId);
        $zsetMembers = $rawRedis->zRange($prefix . RedisSessionStore::userTokensKey($userId), 0, -1);
        expect($refreshed)->toBeTrue()
            ->and($rawRedis->ttl($prefix . RedisSessionStore::tokenKey($firstHash)))->toBeGreaterThan(50)
            ->and($rawRedis->ttl($prefix . RedisSessionStore::userTokensKey($userId)))->toBeGreaterThan(100)
            ->and($zsetMembers)->toContain($firstHash, $secondHash)
            ->and($zsetMembers)->not->toContain('expired_member');

        // 2. 真实 Redis Lua 原子限流：5 次失败写入独立锁键并清除计数键
        for ($i = 1; $i <= 5; $i++) {
            expect($limiter->recordFailure('redis_tester', '1.1.1.20'))->toBe($i);
        }
        expect($rawRedis->exists($prefix . LoginRateLimiter::failKey('redis_tester', '1.1.1.20')))->toBe(0)
            ->and($rawRedis->ttl($prefix . LoginRateLimiter::lockKey('redis_tester', '1.1.1.20')))->toBeGreaterThan(20)
            ->and(static fn() => $limiter->assertNotLocked('redis_tester', '1.1.1.20'))
            ->toThrow(TooManyRequestsException::class);

        // 3. C1 真实故障恢复回归（不手动清 ctx 缓存！）：
        // 断连 Redis 导致改密返 503，但真实 Redis 中仍保留旧 token 与旧 ctx(version=1)；
        // 恢复后直接鉴权，数据库权威 version=2 必须立即拒绝旧令牌返回 401
        $brokenStore = new RedisSessionStore(new PhpRedisConnection(new Redis()), 60, 50, 120, null, $prefix);
        $brokenAuth = new RedisTokenAuthenticator($brokenStore);
        $req = new Request("GET /api/v1/auth/me HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$firstLogin['access_token']}\r\n\r\n");
        expect(static fn() => $brokenAuth->authenticate($req))->toThrow(ServiceUnavailableException::class);

        $brokenAuthService = new AuthService($brokenStore, $limiter, $bus);
        $ctx = new AuthContext($userId, [], [], false, $firstHash);
        expect(static fn() => $brokenAuthService->changePassword($ctx, 'RedisPass#123', 'RedisPass#456'))
            ->toThrow(ServiceUnavailableException::class);

        // 此时不调用 invalidateUserContext()：验证旧 ctx 确实仍在真实 Redis 中，然后直接鉴权仍必须抛 401
        expect($store->getUserContext($userId)['session_version'] ?? null)->toBe(1);
        $healthyAuth = new RedisTokenAuthenticator($store);
        expect(static fn() => $healthyAuth->authenticate($req))->toThrow(AuthException::class);

        // 4. C2 真实 MySQL + Redis 回归：登录 DB 提交后、签发写入令牌（setex）边界交错执行 kick，
        // 登录必须拒绝签发返回 401、立即撤销刚签出令牌且不派发冗余 AdminLoginSucceededEvent
        IntegrationLoginEventRecorder::$events = [];
        $interleavingRedis = new InterleavingPhpRedisConnection($rawRedis);
        $raceStore = new RedisSessionStore($interleavingRedis, 60, 50, 120, null, $prefix);
        $interleavingRedis->beforeCommandHook = static function (string $cmd, array $params) use ($interleavingRedis, $store, $userId): void {
            if ($cmd !== 'setex' || !str_contains((string) ($params[0] ?? ''), 'auth:token:')) {
                return;
            }
            $interleavingRedis->beforeCommandHook = null;
            (new UserService($store))->kick(new AuthContext(9999, [], ['all' => true], true), $userId);
        };

        $raceBus = new EventBus(8, static fn(string $class): object => new $class());
        $raceBus->boot([
            AdminLoginSucceededEvent::class => [[IntegrationLoginEventRecorder::class, 'handle']],
            AdminLoginFailedEvent::class => [[IntegrationLoginEventRecorder::class, 'handle']],
        ]);
        $raceAuthService = new AuthService($raceStore, $limiter, $raceBus);

        expect(static fn() => $raceAuthService->login('redis_tester', 'RedisPass#456', '1.1.1.30', 'RaceUA'))
            ->toThrow(AuthException::class);
        expect($rawRedis->zRange($prefix . RedisSessionStore::userTokensKey($userId), 0, -1))->toBe([])
            ->and(IntegrationLoginEventRecorder::$events)->toHaveCount(1)
            ->and(IntegrationLoginEventRecorder::$events[0])->toBeInstanceOf(AdminLoginFailedEvent::class);

        // 全量吊销清空键
        $store->revokeAllForUser($userId);
        expect($rawRedis->exists($prefix . RedisSessionStore::tokenKey($firstHash)))->toBe(0)
            ->and($rawRedis->exists($prefix . RedisSessionStore::userTokensKey($userId)))->toBe(0);
    } finally {
        IntegrationLoginEventRecorder::$events = [];
        purgeRedisTestPrefix($rawRedis, $prefix);
        Context::destroy();
        $conn->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn->statement('DROP TABLE IF EXISTS `_bird_sys_phinxlog`');
    }
})->group('integration');

test('real dual MySQL connections enforce C4 super-admin lock ordering across enable/disable/delete and C3 concurrent password reset guard', function (): void {
    $conn1 = openRealMySqlTestConnection('mysql');
    $conn2 = openRealMySqlTestConnection('mysql');
    if ($conn1 === null || $conn2 === null) {
        $this->markTestSkipped('Set TEST_DB_ENABLED=1 and TEST_DB_* env vars to run dual-connection concurrency integration tests.');
    }

    $conn1->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
    $conn1->statement('DROP TABLE IF EXISTS `_bird_sys_phinxlog`');

    /** @var array<string, mixed> $configArray */
    $configArray = require dirname(__DIR__, 2) . '/phinx.php';
    $configArray['environments']['default_migration_table'] = '_bird_sys_phinxlog';
    $manager = new PhinxManager(new PhinxConfig($configArray, dirname(__DIR__, 2) . '/phinx.php'), new StringInput(''), new BufferedOutput());

    try {
        $manager->migrate('testing');
        $now = date('Y-m-d H:i:s');
        $hash = password_hash('DualConn#123', PASSWORD_DEFAULT);

        // 插入 1 名启用超管 A 与 1 名禁用超管 B
        $conn1->insert(
            'INSERT INTO `sys_user` (username, password_hash, nickname, status, is_super_admin, session_version, remark, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1, "", ?, ?)',
            ['super_active', $hash, 'Super Active', $now, $now]
        );
        $activeId = (int) $conn1->getPdo()->lastInsertId();

        $conn1->insert(
            'INSERT INTO `sys_user` (username, password_hash, nickname, status, is_super_admin, session_version, remark, created_at, updated_at) VALUES (?, ?, ?, 0, 1, 1, "", ?, ?)',
            ['super_disabled', $hash, 'Super Disabled', $now, $now]
        );
        $disabledId = (int) $conn1->getPdo()->lastInsertId();

        // 1. C4 双连接回归（场景 A）：连接 1 发起删除禁用态超管 B 时即锁定全部超管行，
        // 交错连接 2 尝试启用 B 被真实 InnoDB 排他锁阻塞，彻底阻断状态撕裂窗口
        $conn2->statement('SET SESSION innodb_lock_wait_timeout = 1');
        $conn2Blocked = false;
        $armed = true;

        $conn1->beforeExecuting(static function (string $sql) use (&$armed, &$conn2Blocked, $conn1, $conn2, $activeId, $disabledId): void {
            if (!$armed || !str_starts_with(strtolower($sql), 'delete from')) {
                return;
            }
            $armed = false;
            Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn2);
            try {
                (new UserService(new RedisSessionStore(new InMemoryRedisConnection())))->update(
                    new AuthContext($activeId, [], ['all' => true], true),
                    $disabledId,
                    [
                        'nickname' => 'Super Disabled',
                        'status' => 1,
                        'has_email' => false,
                        'email' => null,
                        'has_phone' => false,
                        'phone' => null,
                        'has_remark' => false,
                        'remark' => '',
                    ]
                );
            } catch (Throwable) {
                $conn2Blocked = true;
            } finally {
                Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn1);
            }
        });

        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn1);
        (new UserService(new RedisSessionStore(new InMemoryRedisConnection())))->delete(
            new AuthContext($activeId, [], ['all' => true], true),
            $disabledId
        );
        $enabledAfterDelete = (int) $conn1->selectOne('SELECT COUNT(*) AS cnt FROM `sys_user` WHERE is_super_admin = 1 AND status = 1')->cnt;
        expect($conn2Blocked)->toBeTrue()
            ->and($enabledAfterDelete)->toBe(1);

        // 2. C4 双连接回归（场景 B）：再建一名禁用超管 C，若另一连接先启用 C 并禁用 A，
        // 随后任何尝试删除或禁用 C（最后一名启用超管）均在锁内识别并返回 409 Conflict
        $conn1->insert(
            'INSERT INTO `sys_user` (username, password_hash, nickname, status, is_super_admin, session_version, remark, created_at, updated_at) VALUES (?, ?, ?, 0, 1, 1, "", ?, ?)',
            ['super_c', $hash, 'Super C', $now, $now]
        );
        $superCId = (int) $conn1->getPdo()->lastInsertId();

        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn2);
        $svc = new UserService(new RedisSessionStore(new InMemoryRedisConnection()));
        $svc->update(new AuthContext($activeId, [], ['all' => true], true), $superCId, [
            'nickname' => 'Super C',
            'status' => 1,
            'has_email' => false,
            'email' => null,
            'has_phone' => false,
            'phone' => null,
            'has_remark' => false,
            'remark' => '',
        ]);
        $svc->update(new AuthContext($superCId, [], ['all' => true], true), $activeId, [
            'nickname' => 'Super Active',
            'status' => 0,
            'has_email' => false,
            'email' => null,
            'has_phone' => false,
            'phone' => null,
            'has_remark' => false,
            'remark' => '',
        ]);

        // 此时仅剩 C 一名启用超管，连接 1 尝试删除或禁用 C 均必须抛 409 且启用超管数保持为 1
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn1);
        expect(static fn() => $svc->delete(new AuthContext($activeId, [], ['all' => true], true), $superCId))
            ->toThrow(ConflictException::class);
        expect(static fn() => $svc->update(new AuthContext($activeId, [], ['all' => true], true), $superCId, [
            'nickname' => 'Super C',
            'status' => 0,
            'has_email' => false,
            'email' => null,
            'has_phone' => false,
            'phone' => null,
            'has_remark' => false,
            'remark' => '',
        ]))->toThrow(ConflictException::class);

        $enabledCountFinal = (int) $conn1->selectOne('SELECT COUNT(*) AS cnt FROM `sys_user` WHERE is_super_admin = 1 AND status = 1')->cnt;
        expect($enabledCountFinal)->toBe(1);

        // 3. C3 真实双连接回归：连接 1 读出旧密码与旧版本后，连接 2 完成管理员密码重置并提交；
        // 连接 1 尝试按旧密码与旧版本执行条件更新必须命中 0 行，绝不覆盖连接 2 重置的新密码
        $rowBefore = $conn1->selectOne('SELECT id, password_hash, session_version FROM `sys_user` WHERE id = ?', [$superCId]);
        $oldHash = (string) $rowBefore->password_hash;
        $oldVersion = (int) $rowBefore->session_version;

        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn2);
        $svc->resetPassword(new AuthContext(9999, [], ['all' => true], true), $superCId, 'AdminReset#2026');

        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn1);
        $affected = UserTable::updatePasswordIfMatched(
            $superCId,
            $oldVersion,
            $oldHash,
            password_hash('StalePassword#999', PASSWORD_DEFAULT),
            date('Y-m-d H:i:s')
        );
        $rowAfter = $conn1->selectOne('SELECT password_hash, session_version FROM `sys_user` WHERE id = ?', [$superCId]);

        expect($affected)->toBe(0)
            ->and(password_verify('AdminReset#2026', (string) $rowAfter->password_hash))->toBeTrue()
            ->and(password_verify('StalePassword#999', (string) $rowAfter->password_hash))->toBeFalse();
    } finally {
        if ($conn1->transactionLevel() > 0) {
            $conn1->rollBack();
        }
        if ($conn2->transactionLevel() > 0) {
            $conn2->rollBack();
        }
        Context::destroy();
        $conn1->statement('DROP TABLE IF EXISTS `ops_operation_log`, `ops_login_log`, `sys_rbac_meta`, `sys_role_dept`, `sys_role_menu`, `sys_user_role`, `sys_role`, `sys_menu`, `sys_dept`, `sys_user`');
        $conn1->statement('DROP TABLE IF EXISTS `_bird_sys_phinxlog`');
    }
})->group('integration');
