<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\module\system\command\InitAdminCommand;
use app\module\system\service\RedisSessionStore;
use Symfony\Component\Console\Application;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

/**
 * 构造绑定标准 HelperSet 的 InitAdminCommand Tester，支持测试交互式 QuestionHelper 提问与隐藏密码输入。
 *
 * @param resource|null $stdinStream
 */
function makeInitAdminTester(?RedisSessionStore $store = null, $stdinStream = null): CommandTester
{
    $app = new Application('test');
    $command = new InitAdminCommand($store, $stdinStream);
    $app->addCommand($command);

    return new CommandTester($command);
}

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('php webman list registers system:init-admin via system/module.php commands manifest', function (): void {
    $webmanBin = dirname(__DIR__, 3) . '/webman';
    $cmd = sprintf('%s %s list --no-ansi', escapeshellarg(PHP_BINARY), escapeshellarg($webmanBin));
    $lines = [];
    $exitCode = 0;
    exec($cmd, $lines, $exitCode);

    expect($exitCode)->toBe(0)
        ->and(implode("\n", $lines))->toContain('system:init-admin');
});

test('system:init-admin creates enabled super admin in interactive mode with hidden password confirmation and never echoes plaintext password', function (): void {
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis);

    // 1. 交互模式两次密码不一致直接失败，不写库
    $mismatchTester = makeInitAdminTester($store);
    $mismatchTester->setInputs(['Root_Admin', 'Root Display', 'SecretPass#1', 'DifferentPass#2']);
    $mismatchCode = $mismatchTester->execute([], ['interactive' => true]);

    expect($mismatchCode)->toBe(Command::FAILURE)
        ->and($mismatchTester->getDisplay())->toContain('Password confirmation does not match')
        ->and($conn->rows)->toBe([]);

    // 2. 交互模式成功创建，输出不泄露明文密码
    $tester = makeInitAdminTester($store);
    $tester->setInputs(['  Root_Admin  ', 'Root Display', 'SecretPass#1', 'SecretPass#1']);
    $exitCode = $tester->execute([], ['interactive' => true]);
    $display = $tester->getDisplay();

    expect($exitCode)->toBe(Command::SUCCESS)
        ->and($display)->toContain('initialized successfully')
        ->and($display)->not->toContain('SecretPass#1')
        ->and($conn->rows)->toHaveCount(1);

    $created = array_values($conn->rows)[0];
    expect($created['username'])->toBe('root_admin')
        ->and($created['nickname'])->toBe('Root Display')
        ->and($created['is_super_admin'])->toBe(1)
        ->and($created['status'])->toBe(1)
        ->and($created['session_version'])->toBe(1)
        ->and($created['dept_id'])->toBeNull()
        ->and(password_verify('SecretPass#1', (string) $created['password_hash']))->toBeTrue();
});

test('system:init-admin supports non-interactive --password-stdin and --password, validates inputs, and enforces idempotency/conflict guards', function (): void {
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis);

    // 1. 非交互缺密码拒绝
    $noPwdTester = makeInitAdminTester($store);
    expect($noPwdTester->execute(['--username' => 'admin'], ['interactive' => false]))->toBe(Command::FAILURE)
        ->and($noPwdTester->getDisplay())->toContain('Password is required');

    // 2. 同时传入 --password 与 --password-stdin 拒绝
    $bothPwdTester = makeInitAdminTester($store);
    expect($bothPwdTester->execute([
        '--username' => 'admin',
        '--password' => 'StrongPass#1',
        '--password-stdin' => true,
    ], ['interactive' => false]))->toBe(Command::FAILURE);

    // 3. 弱密码与非法用户名拒绝
    $weakTester = makeInitAdminTester($store);
    expect($weakTester->execute([
        '--username' => 'admin',
        '--password' => 'short7',
    ], ['interactive' => false]))->toBe(Command::FAILURE);

    $badUserTester = makeInitAdminTester($store);
    expect($badUserTester->execute([
        '--username' => 'a!',
        '--password' => 'StrongPass#1',
    ], ['interactive' => false]))->toBe(Command::FAILURE);

    // 4. --password-stdin 管道创建成功
    $stream = fopen('php://memory', 'r+');
    expect($stream)->not->toBeFalse();
    /** @var resource $stream */
    fwrite($stream, "PipeSecret#2026\n");
    rewind($stream);

    $stdinTester = makeInitAdminTester($store, $stream);
    $code = $stdinTester->execute([
        '--username' => 'Ops_Root',
        '--nickname' => 'Ops Root',
        '--password-stdin' => true,
    ], ['interactive' => false]);
    fclose($stream);

    expect($code)->toBe(Command::SUCCESS)
        ->and($conn->rows)->toHaveCount(1);
    $firstRow = array_values($conn->rows)[0];
    $originalHash = (string) $firstRow['password_hash'];
    expect(password_verify('PipeSecret#2026', $originalHash))->toBeTrue();

    // 5. 同名启用态超管重复执行默认幂等跳过，不改原密码
    $skipTester = makeInitAdminTester($store);
    $skipCode = $skipTester->execute([
        '--username' => 'ops_root',
        '--password' => 'AnotherPass#99',
    ], ['interactive' => false]);
    expect($skipCode)->toBe(Command::SUCCESS)
        ->and($skipTester->getDisplay())->toContain('already exists; skipped')
        ->and($conn->rows[$firstRow['id']]['password_hash'])->toBe($originalHash);

    // 6. 同名普通管理员或被禁用超管冲突报错中止
    $conn->seedUser([
        'username' => 'normal_user',
        'password_hash' => password_hash('NormalPass#1', PASSWORD_DEFAULT),
        'nickname' => 'Normal',
        'status' => 1,
        'is_super_admin' => 0,
    ]);
    $conflictTester = makeInitAdminTester($store);
    expect($conflictTester->execute([
        '--username' => 'normal_user',
        '--password' => 'StrongPass#1',
    ], ['interactive' => false]))->toBe(Command::FAILURE)
        ->and($conflictTester->getDisplay())->toContain('not an enabled super admin');

    $conn->rows[$firstRow['id']]['status'] = 0;
    $disabledConflictTester = makeInitAdminTester($store);
    expect($disabledConflictTester->execute([
        '--username' => 'ops_root',
        '--password' => 'StrongPass#1',
    ], ['interactive' => false]))->toBe(Command::FAILURE);
});

test('system:init-admin --reset-password updates enabled super admin password, bumps session_version, revokes sessions, and reports Redis failure', function (): void {
    $conn = new InMemoryUserConnection();
    $superId = $conn->seedUser([
        'username' => 'admin',
        'password_hash' => password_hash('OldAdmin#123', PASSWORD_DEFAULT),
        'nickname' => 'Admin',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    $normalId = $conn->seedUser([
        'username' => 'member',
        'password_hash' => password_hash('Member#123', PASSWORD_DEFAULT),
        'nickname' => 'Member',
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis);

    // 1. 不存在账号与普通账号不可通过 --reset-password 重置
    $missingReset = makeInitAdminTester($store);
    expect($missingReset->execute([
        '--username' => 'ghost',
        '--password' => 'NewReset#123',
        '--reset-password' => true,
    ], ['interactive' => false]))->toBe(Command::FAILURE);

    $nonSuperReset = makeInitAdminTester($store);
    expect($nonSuperReset->execute([
        '--username' => 'member',
        '--password' => 'NewReset#123',
        '--reset-password' => true,
    ], ['interactive' => false]))->toBe(Command::FAILURE)
        ->and($conn->rows[$normalId]['session_version'])->toBe(1);

    // 2. 成功重置启用态超管密码，session_version 递增且旧活跃会话被同步吊销
    $issued = $store->issueToken($superId, 1, '127.0.0.1', 'UA');
    $okReset = makeInitAdminTester($store);
    $okCode = $okReset->execute([
        '--username' => 'admin',
        '--password' => 'EmergencyPass#2026',
        '--reset-password' => true,
    ], ['interactive' => false]);

    expect($okCode)->toBe(Command::SUCCESS)
        ->and($conn->rows[$superId]['session_version'])->toBe(2)
        ->and(password_verify('EmergencyPass#2026', (string) $conn->rows[$superId]['password_hash']))->toBeTrue()
        ->and($store->getTokenPayload($issued['token_hash']))->toBeNull();

    // 3. Redis 不可用时：DB 已更新版本与新密码，命令输出明确告警并返回 FAILURE
    $redis->failAll = true;
    $redisFailReset = makeInitAdminTester($store);
    $failCode = $redisFailReset->execute([
        '--username' => 'admin',
        '--password' => 'EmergencyPass#2027',
        '--reset-password' => true,
    ], ['interactive' => false]);

    expect($failCode)->toBe(Command::FAILURE)
        ->and($redisFailReset->getDisplay())->toContain('Redis session cleanup failed')
        ->and($conn->rows[$superId]['session_version'])->toBe(3)
        ->and(password_verify('EmergencyPass#2027', (string) $conn->rows[$superId]['password_hash']))->toBeTrue();
});
