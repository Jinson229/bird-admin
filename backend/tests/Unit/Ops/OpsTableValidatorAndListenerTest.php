<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\common\event\HttpOperationCompletedEvent;
use app\common\exception\ValidationException;
use app\common\log\SensitiveDataProcessor;
use app\module\ops\listener\LoginLogListener;
use app\module\ops\listener\OperationLogListener;
use app\module\ops\table\LoginLogTable;
use app\module\ops\table\OperationLogTable;
use app\module\ops\validator\LoginLogListValidator;
use app\module\ops\validator\OperationLogListValidator;
use app\module\system\event\AdminLoggedOutEvent;
use app\module\system\event\AdminLoginFailedEvent;
use app\module\system\event\AdminLoginSucceededEvent;
use Illuminate\Database\Connection;
use Illuminate\Database\QueryException;
use Monolog\DateTimeImmutable as MonologDateTimeImmutable;
use Monolog\Logger;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('ops audit Table classes declare zero static properties, use unified created_at, and strictly isolate list vs detail columns', function (): void {
    foreach ([LoginLogTable::class, OperationLogTable::class] as $class) {
        $ref = new ReflectionClass($class);
        expect($ref->getStaticProperties())->toBe([]);
    }

    // 列表摘要列严禁包含 user_agent / request_query / request_body / error_message（防 list 权限绕过 view）
    expect(LoginLogTable::LIST_COLUMNS)->not->toContain(LoginLogTable::COL_USER_AGENT)
        ->and(LoginLogTable::DETAIL_COLUMNS)->toContain(LoginLogTable::COL_USER_AGENT)
        ->and(LoginLogTable::LIST_COLUMNS)->toContain(LoginLogTable::COL_CREATED_AT);

    expect(OperationLogTable::LIST_COLUMNS)->not->toContain(OperationLogTable::COL_REQUEST_QUERY)
        ->and(OperationLogTable::LIST_COLUMNS)->not->toContain(OperationLogTable::COL_REQUEST_BODY)
        ->and(OperationLogTable::LIST_COLUMNS)->not->toContain(OperationLogTable::COL_ERROR_MESSAGE)
        ->and(OperationLogTable::LIST_COLUMNS)->not->toContain(OperationLogTable::COL_USER_AGENT)
        ->and(OperationLogTable::DETAIL_COLUMNS)->toContain(OperationLogTable::COL_REQUEST_QUERY)
        ->and(OperationLogTable::DETAIL_COLUMNS)->toContain(OperationLogTable::COL_REQUEST_BODY)
        ->and(OperationLogTable::DETAIL_COLUMNS)->toContain(OperationLogTable::COL_ERROR_MESSAGE)
        ->and(OperationLogTable::DETAIL_COLUMNS)->toContain(OperationLogTable::COL_USER_AGENT);
});

test('LoginLogListValidator and OperationLogListValidator enforce pagination 1..100, Asia/Shanghai timezone conversion, closed range start_time <= end_time, and whitelist sorting', function (): void {
    // UTC ISO 8601 自动换算为 Asia/Shanghai (+08:00)
    $parsed = LoginLogListValidator::validateInput([
        'page' => '2',
        'page_size' => '50',
        'action' => 'LOGIN',
        'status' => '1',
        'start_time' => '2026-12-07T00:00:00Z',
        'end_time' => '2026-12-07 09:30:00',
        'sort_by' => 'created_at',
        'sort_dir' => 'asc',
    ]);

    expect($parsed['page'])->toBe(2)
        ->and($parsed['page_size'])->toBe(50)
        ->and($parsed['action'])->toBe('login')
        ->and($parsed['status'])->toBe(1)
        ->and($parsed['start_time'])->toBe('2026-12-07 08:00:00')
        ->and($parsed['end_time'])->toBe('2026-12-07 09:30:00')
        ->and($parsed['sort_dir'])->toBe('asc');

    // 非法分页、start_time > end_time、非法格式、非白名单排序均返回 422
    expect(static fn() => LoginLogListValidator::validateInput([
        'page' => 0,
        'page_size' => 101,
        'action' => 'unknown',
        'status' => 2,
        'start_time' => '2026-12-07 12:00:00',
        'end_time' => '2026-12-07 10:00:00',
        'sort_by' => 'password',
    ]))->toThrow(ValidationException::class);

    $opParsed = OperationLogListValidator::validateInput([
        'method' => 'post',
        'http_status' => '422',
        'start_time' => '2026-12-07T08:00:00+08:00',
        'end_time' => '2026-12-07T08:00:00+08:00',
        'sort_by' => 'duration_ms',
    ]);
    expect($opParsed['method'])->toBe('POST')
        ->and($opParsed['http_status'])->toBe(422)
        ->and($opParsed['start_time'])->toBe('2026-12-07 08:00:00')
        ->and($opParsed['end_time'])->toBe('2026-12-07 08:00:00');

    expect(static fn() => OperationLogListValidator::validateInput([
        'page_size' => 'abc',
        'method' => 'TRACE',
        'http_status' => 999,
        'start_time' => 'not-a-date',
    ]))->toThrow(ValidationException::class);
});

test('LoginLogListener and OperationLogListener isolate QueryException with synthetic secrets/SQL and never leak raw exception messages after SensitiveDataProcessor', function (): void {
    $syntheticSecret = 'SYNTH_SECRET_MARKER_99812';
    $syntheticSql = 'INSERT INTO ops_operation_log (request_body) VALUES (?)';

    // 注入抛出包含 SQL 与合成敏感绑定参数的真实 QueryException 的连接
    $brokenConn = new class ($syntheticSql, $syntheticSecret) extends Connection {
        private string $sql;

        private string $secret;

        public function __construct(string $sql, string $secret)
        {
            $this->sql = $sql;
            $this->secret = $secret;
        }

        public function insert($query, $bindings = []): bool
        {
            throw new QueryException(
                'mysql',
                $this->sql,
                ['payload' => $this->secret],
                new PDOException('SQLSTATE[HY000]: secret=' . $this->secret)
            );
        }

        public function affectingStatement($query, $bindings = []): int
        {
            throw new QueryException(
                'mysql',
                $this->sql,
                ['payload' => $this->secret],
                new PDOException('SQLSTATE[HY000]: secret=' . $this->secret)
            );
        }
    };
    $brokenConn->useDefaultQueryGrammar();
    $brokenConn->useDefaultPostProcessor();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $brokenConn);

    $processor = new SensitiveDataProcessor();
    $expectedKeys = [
        'event', 'request_id', 'user_id', 'method', 'path', 'route_name', 'exception_class', 'error_category',
    ];

    $loginErrors = [];
    $loginListener = new LoginLogListener(null, static function (string $msg, array $ctx) use (&$loginErrors): void {
        $loginErrors[] = ['message' => $msg, 'context' => $ctx];
    });

    $loginListener->onLoginSucceeded(new AdminLoginSucceededEvent(1, 'admin', '127.0.0.1', str_repeat('U', 700), 'req-1', '2026-12-07T10:00:00+08:00'));
    $loginListener->onLoginFailed(new AdminLoginFailedEvent('attacker', 'invalid_credentials', '10.0.0.1', 'curl/8', 'req-2', '2026-12-07T10:00:01+08:00'));
    expect($loginErrors)->toHaveCount(2);

    foreach ($loginErrors as $entry) {
        expect(array_keys($entry['context']))->toBe($expectedKeys);
        $processed = $processor([
            'message' => $entry['message'],
            'context' => $entry['context'],
            'level' => Logger::ERROR,
            'level_name' => 'ERROR',
            'channel' => 'default',
            'datetime' => new MonologDateTimeImmutable(true),
            'extra' => [],
        ]);
        $serialized = json_encode($processed, JSON_THROW_ON_ERROR);
        expect($serialized)->not->toContain($syntheticSecret)
            ->and($serialized)->not->toContain('INSERT INTO')
            ->and($serialized)->not->toContain('SQLSTATE');
    }

    $opErrors = [];
    $opListener = new OperationLogListener(null, static function (string $msg, array $ctx) use (&$opErrors): void {
        $opErrors[] = ['message' => $msg, 'context' => $ctx];
    });
    $opListener->onOperationCompleted(new HttpOperationCompletedEvent(
        1,
        'admin',
        'POST',
        '/api/v1/system/users',
        'system.users.store',
        'system:user:create',
        '新建管理员',
        null,
        '{"secret":"***"}',
        200,
        0,
        '',
        12,
        '127.0.0.1',
        'Mozilla/5.0',
        'req-op-1',
        '2026-12-07 10:00:02'
    ));

    expect($opErrors)->toHaveCount(1)
        ->and(array_keys($opErrors[0]['context']))->toBe($expectedKeys);
    $processedOp = $processor([
        'message' => $opErrors[0]['message'],
        'context' => $opErrors[0]['context'],
        'level' => Logger::ERROR,
        'level_name' => 'ERROR',
        'channel' => 'default',
        'datetime' => new MonologDateTimeImmutable(true),
        'extra' => [],
    ]);
    $serializedOp = json_encode($processedOp, JSON_THROW_ON_ERROR);
    expect($serializedOp)->not->toContain($syntheticSecret)
        ->and($serializedOp)->not->toContain('INSERT INTO')
        ->and($serializedOp)->not->toContain('SQLSTATE');
});

test('LoginLogListener::onLoggedOut directly preserves event username snapshot without redundant UserApi lookup', function (): void {
    $conn = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    // 即使 sys_user 表中已不存在该用户，登出日志仍直接使用事件自带的 username 快照且不查询 sys_user
    $listener = new LoginLogListener();
    $listener->onLoggedOut(new AdminLoggedOutEvent(99, 'DeletedAdmin', '10.0.0.8', 'Browser/1.0', 'req-out-1', '2026-12-07T11:00:00+08:00'));

    expect($conn->loginLogs)->toHaveCount(1)
        ->and($conn->loginLogs[1]['username'])->toBe('deletedadmin')
        ->and($conn->loginLogs[1]['action'])->toBe('logout');
    $sysUserSelects = array_filter($conn->executedSql, static fn(string $sql): bool => str_contains($sql, 'sys_user'));
    expect($sysUserSelects)->toBe([]);
});
