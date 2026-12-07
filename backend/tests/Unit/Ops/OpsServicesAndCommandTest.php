<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\common\exception\NotFoundException;
use app\common\module\ModuleBootstrap;
use app\common\runtime\WorkerClock;
use app\module\ops\command\PruneLogsCommand;
use app\module\ops\service\LoginLogService;
use app\module\ops\service\OperationLogService;
use app\module\ops\service\ServerMonitorService;
use app\module\ops\validator\LoginLogListValidator;
use app\module\ops\validator\OperationLogListValidator;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

/**
 * 在子进程启动受控本地 TCP 模拟服务，返回端口与进程句柄供真实网络截止时间测试使用。
 *
 * @return array{port: int, proc: resource, pipes: array<int, resource>}
 */
function spawnSlowTcpStubServer(string $inlinePhpCode): array
{
    $cmd = [PHP_BINARY, '-r', $inlinePhpCode];
    $proc = proc_open($cmd, [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ], $pipes);
    expect(is_resource($proc))->toBeTrue();

    stream_set_timeout($pipes[1], 5);
    $line = fgets($pipes[1]);
    expect(is_string($line) && str_starts_with(trim($line), 'PORT:'))->toBeTrue();
    $port = (int) substr(trim((string) $line), 5);
    expect($port)->toBeGreaterThan(0);

    return ['port' => $port, 'proc' => $proc, 'pipes' => $pipes];
}

/**
 * @param array{port: int, proc: resource, pipes: array<int, resource>} $stub
 */
function stopSlowTcpStubServer(array $stub): void
{
    foreach ($stub['pipes'] as $pipe) {
        if (is_resource($pipe)) {
            fclose($pipe);
        }
    }
    if (is_resource($stub['proc'])) {
        proc_terminate($stub['proc']);
        proc_close($stub['proc']);
    }
}

test('LoginLogService and OperationLogService enrich nicknames via single batched UserApi::findByIds(), isolate list vs detail payloads, and filter closed time ranges', function (): void {
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $conn->seedUser(['id' => 1, 'username' => 'admin', 'nickname' => '超管一号', 'status' => 1, 'is_super_admin' => 1]);
    $conn->seedUser(['id' => 2, 'username' => 'ops_user', 'nickname' => '运维小王', 'status' => 1]);

    $conn->seedLoginLog([
        'id' => 1,
        'user_id' => 1,
        'username' => 'admin',
        'action' => 'login',
        'status' => 1,
        'client_ip' => '10.0.0.1',
        'user_agent' => 'Mozilla/5.0 SecretBrowser',
        'request_id' => 'req-login-1',
        'created_at' => '2026-12-07 08:00:00',
    ]);
    $conn->seedLoginLog([
        'id' => 2,
        'user_id' => null,
        'username' => 'ghost',
        'action' => 'login',
        'status' => 0,
        'reason' => 'invalid_credentials',
        'client_ip' => '10.0.0.99',
        'user_agent' => 'curl/8.0',
        'request_id' => 'req-login-2',
        'created_at' => '2026-12-07 09:00:00',
    ]);

    $conn->seedOperationLog([
        'id' => 10,
        'user_id' => 2,
        'username' => 'ops_user',
        'method' => 'POST',
        'path' => '/api/v1/system/users',
        'route_name' => 'system.users.store',
        'permission_code' => 'system:user:create',
        'action_label' => '新建管理员',
        'request_query' => '{"source":"ui"}',
        'request_body' => '{"username":"newbie","password":"***","email":"***"}',
        'http_status' => 200,
        'response_code' => 0,
        'error_message' => '',
        'duration_ms' => 18,
        'client_ip' => '10.0.0.2',
        'user_agent' => 'Chrome/130',
        'request_id' => 'req-op-10',
        'created_at' => '2026-12-07 09:30:00',
    ]);

    $loginSvc = new LoginLogService();
    $conn->executedSql = [];
    $loginPage = $loginSvc->list(LoginLogListValidator::validateInput([
        'start_time' => '2026-12-07 08:00:00',
        'end_time' => '2026-12-07 09:00:00',
    ]));

    expect($loginPage['total'])->toBe(2)
        ->and($loginPage['items'])->toHaveCount(2)
        ->and($loginPage['items'][0]['username'])->toBe('ghost')
        ->and($loginPage['items'][0]['nickname'])->toBeNull()
        ->and($loginPage['items'][1]['nickname'])->toBe('超管一号')
        // 列表严禁泄露 user_agent
        ->and(array_key_exists('user_agent', $loginPage['items'][0]))->toBeFalse()
        ->and($loginPage['items'][1]['created_at'])->toBe('2026-12-07T08:00:00+08:00');

    // 验证仅 1 次批量查 sys_user（防 N+1）
    $sysUserSqlCount = count(array_filter($conn->executedSql, static fn(string $sql): bool => str_contains($sql, 'sys_user')));
    expect($sysUserSqlCount)->toBe(1);

    $loginDetail = $loginSvc->detail(1);
    expect($loginDetail['user_agent'])->toBe('Mozilla/5.0 SecretBrowser')
        ->and($loginDetail['nickname'])->toBe('超管一号');
    expect(static fn() => $loginSvc->detail(999))->toThrow(NotFoundException::class);

    $opSvc = new OperationLogService();
    $opPage = $opSvc->list(OperationLogListValidator::validateInput([
        'method' => 'POST',
        'http_status' => 200,
    ]));

    expect($opPage['total'])->toBe(1)
        ->and($opPage['items'][0]['nickname'])->toBe('运维小王')
        // 操作日志列表严禁返回 request_query/request_body/error_message/user_agent
        ->and(array_key_exists('request_query', $opPage['items'][0]))->toBeFalse()
        ->and(array_key_exists('request_body', $opPage['items'][0]))->toBeFalse()
        ->and(array_key_exists('error_message', $opPage['items'][0]))->toBeFalse()
        ->and(array_key_exists('user_agent', $opPage['items'][0]))->toBeFalse();

    $opDetail = $opSvc->detail(10);
    expect($opDetail['request_query'])->toBe('{"source":"ui"}')
        ->and($opDetail['request_body'])->toBe('{"username":"newbie","password":"***","email":"***"}')
        ->and($opDetail['user_agent'])->toBe('Chrome/130');
    expect(static fn() => $opSvc->detail(999))->toThrow(NotFoundException::class);
});

test('ServerMonitorService reports real Worker uptime after delayed first construction via ModuleBootstrap and isolates errors without leaking secrets', function (): void {
    // 复现真实 Worker 引导后经过一段时间才首次延迟构造 ServerMonitorService
    WorkerClock::reset();
    ModuleBootstrap::start(null);
    usleep(1_100_000);

    $lazyService = new ServerMonitorService(
        null,
        dirname(__DIR__, 3),
        static fn(): string => '8.0.36',
        static fn(): string => '7.2.4'
    );
    $okData = $lazyService->inspect();

    expect($okData['runtime']['php_version'])->toBe(PHP_VERSION)
        ->and($okData['runtime']['timezone'])->toBe('Asia/Shanghai')
        ->and($okData['runtime']['worker_memory_bytes'])->toBeGreaterThan(0)
        ->and($okData['runtime']['worker_uptime_seconds'])->toBeGreaterThanOrEqual(1)
        ->and($okData['disk']['total_bytes'])->toBeInt()
        ->and($okData['disk']['usage_percent'])->toBeFloat()
        ->and($okData['dependencies']['mysql']['status'])->toBe('ok')
        ->and($okData['dependencies']['mysql']['version'])->toBe('8.0.36')
        ->and($okData['dependencies']['mysql']['latency_ms'])->toBeInt()
        ->and($okData['dependencies']['redis']['status'])->toBe('ok')
        ->and($okData['dependencies']['redis']['version'])->toBe('7.2.4');

    // 探活失败与磁盘不可读均隔离降级，绝不抛异常或泄露 DSN/密码
    $degraded = new ServerMonitorService(
        null,
        '/non-existent-disk-mount-xyz',
        static function (): string {
            throw new RuntimeException('Access denied for root@127.0.0.1 using password=supersecret');
        },
        static function (): string {
            throw new RuntimeException('Redis AUTH secret_redis_pass failed');
        }
    );
    $errData = $degraded->inspect();
    $json = json_encode($errData, JSON_THROW_ON_ERROR);

    expect($errData['disk'])->toBe([
        'total_bytes' => null,
        'free_bytes' => null,
        'used_bytes' => null,
        'usage_percent' => null,
    ])
        ->and($errData['dependencies']['mysql'])->toBe(['status' => 'error', 'latency_ms' => null, 'version' => null])
        ->and($errData['dependencies']['redis'])->toBe(['status' => 'error', 'latency_ms' => null, 'version' => null])
        ->and($json)->not->toContain('supersecret')
        ->and($json)->not->toContain('secret_redis_pass');
});

test('ServerMonitorService enforces hard single-deadline abort on real slow TCP Redis and MySQL stubs plus overall probe budget', function (): void {
    // 1. 本地受控慢 Redis 模拟服务：PING 延迟 250ms、INFO 延迟 700ms（串行原会耗 950ms）
    $slowRedisCode = <<<'PHP'
$srv = stream_socket_server("tcp://127.0.0.1:0", $errno, $errstr);
$name = stream_socket_get_name($srv, false);
$port = (int) substr($name, strrpos($name, ":") + 1);
fwrite(STDOUT, "PORT:" . $port . "\n");
fflush(STDOUT);
for ($c = 0; $c < 2; $c++) {
    $client = @stream_socket_accept($srv, 5);
    if (!$client) { break; }
    stream_set_timeout($client, 3);
    $buf = "";
    while (!feof($client)) {
        $chunk = @fread($client, 1024);
        if ($chunk === "" || $chunk === false) { break; }
        $buf .= $chunk;
        if (stripos($buf, "PING") !== false) {
            usleep(250000);
            @fwrite($client, "+PONG\r\n");
            $buf = "";
        } elseif (stripos($buf, "INFO") !== false) {
            usleep(700000);
            @fwrite($client, "$20\r\nredis_version:7.2.4\n\r\n");
            $buf = "";
        }
    }
    fclose($client);
}
fclose($srv);
PHP;

    // 2. 本地受控慢 MySQL 模拟服务：完成合法 v10 初始握手与认证 OK 后，收到 VERSION() SQL 挂起 2500ms 不回包
    $slowMysqlCode = <<<'PHP'
$srv = stream_socket_server("tcp://127.0.0.1:0", $errno, $errstr);
$name = stream_socket_get_name($srv, false);
$port = (int) substr($name, strrpos($name, ":") + 1);
fwrite(STDOUT, "PORT:" . $port . "\n");
fflush(STDOUT);
$writePacket = static function ($sock, int $seq, string $payload): void {
    $len = strlen($payload);
    $hdr = chr($len & 0xff) . chr(($len >> 8) & 0xff) . chr(($len >> 16) & 0xff) . chr($seq & 0xff);
    @fwrite($sock, $hdr . $payload);
};
for ($c = 0; $c < 2; $c++) {
    $client = @stream_socket_accept($srv, 5);
    if (!$client) { break; }
    stream_set_timeout($client, 3);
    // Protocol v10 handshake greeting (mysql_native_password, 20-byte salt)
    $salt1 = "12345678";
    $salt2 = "123456789012\0";
    $greeting = chr(10)
        . "8.0.36-stub\0"
        . pack("V", 1)
        . $salt1 . "\0"
        . pack("v", 0xf7ff)
        . chr(45)
        . pack("v", 2)
        . pack("v", 0x0081)
        . chr(21)
        . str_repeat("\0", 10)
        . $salt2
        . "mysql_native_password\0";
    $writePacket($client, 0, $greeting);
    // 读取客户端认证响应包，回发 OK 包
    $hdr = @fread($client, 4);
    if (is_string($hdr) && strlen($hdr) === 4) {
        $plen = ord($hdr[0]) | (ord($hdr[1]) << 8) | (ord($hdr[2]) << 16);
        if ($plen > 0) { @fread($client, $plen); }
        $writePacket($client, 2, "\x00\x00\x00\x02\x00\x00\x00");
        // 读取探活 SQL 后故意挂起 2.5s 验证 mysqli_poll 在单依赖截止时间瞬间硬中止
        $qhdr = @fread($client, 4);
        if (is_string($qhdr) && strlen($qhdr) === 4) {
            $qlen = ord($qhdr[0]) | (ord($qhdr[1]) << 8) | (ord($qhdr[2]) << 16);
            if ($qlen > 0) { @fread($client, $qlen); }
            usleep(2500000);
        }
    }
    fclose($client);
}
fclose($srv);
PHP;

    $redisStub = spawnSlowTcpStubServer($slowRedisCode);
    $mysqlStub = spawnSlowTcpStubServer($slowMysqlCode);
    $redisStub2 = spawnSlowTcpStubServer($slowRedisCode);
    $mysqlStub2 = spawnSlowTcpStubServer($slowMysqlCode);

    try {
        // 单探针预算 450ms：Redis (250+700ms) 与 MySQL (2500ms) 必须都在 ~450ms 硬中止，不得等待完整 950ms / 2500ms
        $redisOnlySvc = new ServerMonitorService(
            null,
            dirname(__DIR__, 3),
            static fn(): string => '8.0.36',
            null,
            450,
            2500,
            null,
            ['host' => '127.0.0.1', 'port' => $redisStub['port'], 'password' => '', 'database' => 0]
        );
        $t0 = hrtime(true);
        $redisOut = $redisOnlySvc->inspect();
        $redisElapsedMs = (int) round((hrtime(true) - $t0) / 1_000_000);

        expect($redisOut['dependencies']['redis'])->toBe(['status' => 'error', 'latency_ms' => null, 'version' => null])
            ->and($redisElapsedMs)->toBeLessThan(700);

        $mysqlOnlySvc = new ServerMonitorService(
            null,
            dirname(__DIR__, 3),
            null,
            static fn(): string => '7.2.4',
            450,
            2500,
            ['host' => '127.0.0.1', 'port' => $mysqlStub['port'], 'database' => 'test', 'username' => 'root', 'password' => ''],
            null
        );
        $t1 = hrtime(true);
        $mysqlOut = $mysqlOnlySvc->inspect();
        $mysqlElapsedMs = (int) round((hrtime(true) - $t1) / 1_000_000);

        expect($mysqlOut['dependencies']['mysql'])->toBe(['status' => 'error', 'latency_ms' => null, 'version' => null])
            ->and($mysqlElapsedMs)->toBeLessThan(850);

        // 整体总预算 600ms 约束双慢探针串行总耗时，第二个探针自动按剩余时间收窄截止
        $bothSlowSvc = new ServerMonitorService(
            null,
            dirname(__DIR__, 3),
            null,
            null,
            450,
            600,
            ['host' => '127.0.0.1', 'port' => $mysqlStub2['port'], 'database' => 'test', 'username' => 'root', 'password' => ''],
            ['host' => '127.0.0.1', 'port' => $redisStub2['port'], 'password' => '', 'database' => 0]
        );
        $t2 = hrtime(true);
        $bothOut = $bothSlowSvc->inspect();
        $bothElapsedMs = (int) round((hrtime(true) - $t2) / 1_000_000);

        expect($bothOut['dependencies']['mysql']['status'])->toBe('error')
            ->and($bothOut['dependencies']['redis']['status'])->toBe('error')
            ->and($bothElapsedMs)->toBeLessThan(900);
    } finally {
        stopSlowTcpStubServer($redisStub);
        stopSlowTcpStubServer($mysqlStub);
        stopSlowTcpStubServer($redisStub2);
        stopSlowTcpStubServer($mysqlStub2);
    }
});

test('PruneLogsCommand supports --dry-run, multi-chunk (>2 chunks) deletion preserving boundary rows, rejects invalid arguments, and is discovered by php webman list', function (): void {
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    // 250 条早于 90 天的过期记录（跨 3 个 chunk=100 批次）+ 2 条保留期内边界记录
    for ($i = 1; $i <= 250; $i++) {
        $conn->seedLoginLog(['username' => 'old_l_' . $i, 'created_at' => '2025-01-01 00:00:00']);
        $conn->seedOperationLog(['username' => 'old_o_' . $i, 'created_at' => '2025-01-01 00:00:00']);
    }
    $recentLoginId = $conn->seedLoginLog(['username' => 'recent_l', 'created_at' => '2026-12-07 00:00:00']);
    $recentOpId = $conn->seedOperationLog(['username' => 'recent_o', 'created_at' => '2026-12-07 00:00:00']);

    $tester = new CommandTester(new PruneLogsCommand());

    // 1. 非法参数拒绝执行并返回非零退出码
    expect($tester->execute(['--days' => '0']))->toBe(Command::FAILURE);
    expect($tester->execute(['--days' => '9999']))->toBe(Command::FAILURE);
    expect($tester->execute(['--days' => '30', '--chunk' => '10']))->toBe(Command::FAILURE);
    expect($tester->execute(['--days' => '30', '--type' => 'invalid']))->toBe(Command::FAILURE);

    // 2. --dry-run 仅统计不删除
    expect($tester->execute(['--days' => '90', '--dry-run' => true]))->toBe(Command::SUCCESS)
        ->and($tester->getDisplay())->toContain('[DRY-RUN]')
        ->and($tester->getDisplay())->toContain('login_logs=250 operation_logs=250')
        ->and($conn->loginLogs)->toHaveCount(251)
        ->and($conn->operationLogs)->toHaveCount(251);

    // 3. 正式分块清理（chunk=100 跨 3 批次删除 250 条）并精确保留边界记录
    $conn->executedSql = [];
    expect($tester->execute(['--days' => '90', '--chunk' => '100', '--type' => 'all']))->toBe(Command::SUCCESS)
        ->and($tester->getDisplay())->toContain('[PRUNED]')
        ->and($tester->getDisplay())->toContain('login_logs=250 operation_logs=250')
        ->and(array_keys($conn->loginLogs))->toBe([$recentLoginId])
        ->and(array_keys($conn->operationLogs))->toBe([$recentOpId]);

    // 断言确实执行了多次分批 DELETE（250 / 100 = 每表 3 次 DELETE，共 6 次）
    $deleteSqlCount = count(array_filter(
        $conn->executedSql,
        static fn(string $sql): bool => str_starts_with(strtolower(trim($sql)), 'delete from')
    ));
    expect($deleteSqlCount)->toBe(6);

    // 4. 验证 php webman list 自动发现 ops:prune-logs
    $webmanBin = dirname(__DIR__, 3) . '/webman';
    $output = [];
    $exitCode = 0;
    exec(sprintf('php %s list --raw 2>&1', escapeshellarg($webmanBin)), $output, $exitCode);
    expect($exitCode)->toBe(0)
        ->and(implode("\n", $output))->toContain('ops:prune-logs');
});
