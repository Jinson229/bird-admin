<?php

declare(strict_types=1);

use app\common\audit\AuditLog;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\event\HttpOperationCompletedEvent;
use app\common\exception\Handler;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\OperationAuditMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\http\RequestId;
use app\common\module\ModuleRegistry;
use app\module\ops\listener\OperationLogListener;
use app\module\system\controller\AuthController;
use app\module\system\enum\DataScopeType;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\table\UserTable;
use app\module\system\validator\ProfileValidator;
use Monolog\Logger;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\Route;
use Webman\Route\Route as RouteObject;

/**
 * @param array<string, mixed>|null $jsonBody
 * @param array<string, string> $headers
 */
function buildProfileRequest(
    string $method,
    string $path,
    ?array $jsonBody = null,
    array $headers = [],
    string $remoteIp = '127.0.0.1',
): Request {
    $bodyStr = $jsonBody !== null ? json_encode($jsonBody, JSON_THROW_ON_ERROR) : '';
    $raw = "{$method} {$path} HTTP/1.1\r\nHost: localhost\r\n";
    if ($bodyStr !== '') {
        $headers['Content-Type'] = 'application/json';
        $headers['Content-Length'] = (string) strlen($bodyStr);
    }
    foreach ($headers as $name => $value) {
        $raw .= "{$name}: {$value}\r\n";
    }
    $raw .= "\r\n" . $bodyStr;

    return new class ($raw, $remoteIp) extends Request {
        private string $ip;

        public function __construct(string $rawBuffer, string $ip)
        {
            parent::__construct($rawBuffer);
            $this->ip = $ip;
        }

        public function getRemoteIp(): string
        {
            return $this->ip;
        }
    };
}

/**
 * @param list<\Webman\MiddlewareInterface> $middlewares
 * @return array{status: int, request_id: string|null, body: array<string, mixed>}
 */
function dispatchProfileRoute(
    Request $request,
    RouteObject $route,
    array $middlewares,
    callable $action,
): array {
    $request->route = $route;
    $callback = $route->getCallback();
    if (is_array($callback) && isset($callback[0], $callback[1]) && is_string($callback[0]) && is_string($callback[1])) {
        $request->controller = $callback[0];
        $request->action = $callback[1];
    }
    $handler = new Handler(new Logger('test'), false);

    $next = $action;
    for ($i = count($middlewares) - 1; $i >= 0; $i--) {
        $mw = $middlewares[$i];
        $currentNext = $next;
        $next = static function (Request $req) use ($mw, $currentNext): Response {
            return $mw->process($req, $currentNext);
        };
    }

    try {
        /** @var Response $response */
        $response = $next($request);
    } catch (Throwable $e) {
        $response = $handler->render($request, $e);
    }

    /** @var array<string, mixed> $decoded */
    $decoded = json_decode((string) $response->rawBody(), true, 512, JSON_THROW_ON_ERROR);
    $reqIdHeader = $response->getHeader(RequestId::HEADER);

    return [
        'status' => $response->getStatusCode(),
        'request_id' => is_string($reqIdHeader) ? $reqIdHeader : null,
        'body' => $decoded,
    ];
}

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('profile and online session routes register with auth_only, audit annotations, strict whitelist, and full 200/401/404/422/503 contracts', function (): void {
    if (Route::getByName('system.auth.profile.show') === null) {
        $configPath = dirname(__DIR__, 2) . '/config';
        \Webman\Config::load($configPath, ['route', 'bootstrap']);
        Route::load([$configPath]);
    }

    $routeNames = [
        'system.auth.login',
        'system.auth.profile.show',
        'system.auth.profile.update',
        'system.auth.sessions.index',
        'system.auth.sessions.revoke-others',
        'system.auth.sessions.revoke',
    ];
    /** @var array<string, RouteObject> $routes */
    $routes = [];
    foreach ($routeNames as $name) {
        $route = Route::getByName($name);
        expect($route)->not->toBeNull("Missing route: {$name}");
        /** @var RouteObject $route */
        $routes[$name] = $route;
    }

    expect($routes['system.auth.profile.show']->param('auth_only'))->toBeTrue()
        ->and($routes['system.auth.profile.update']->param('auth_only'))->toBeTrue()
        ->and($routes['system.auth.sessions.index']->param('auth_only'))->toBeTrue()
        ->and($routes['system.auth.sessions.revoke-others']->param('auth_only'))->toBeTrue()
        ->and($routes['system.auth.sessions.revoke']->param('auth_only'))->toBeTrue();

    // 验证写接口挂载了 #[AuditLog] 稳定英文动作键元数据
    expect(AuditLog::resolveFromReflection(AuthController::class, 'updateProfile')?->action())->toBe('system.auth.update_profile')
        ->and(AuditLog::resolveFromReflection(AuthController::class, 'revokeSession')?->action())->toBe('system.auth.revoke_session')
        ->and(AuditLog::resolveFromReflection(AuthController::class, 'revokeOtherSessions')?->action())->toBe('system.auth.revoke_other_sessions');

    // 验证 UserTable::PROFILE_WRITABLE_COLUMNS 严格不包含敏感/特权列
    expect(UserTable::PROFILE_WRITABLE_COLUMNS)->toBe([
        UserTable::NICKNAME,
        UserTable::EMAIL,
        UserTable::PHONE,
        UserTable::REMARK,
        UserTable::UPDATED_AT,
    ]);

    // 校验器独立校验：显式 null、空串 422 与忽略特权字段
    $validated = ProfileValidator::validateUpdate([
        'nickname' => '  Alice Updated  ',
        'email' => null,
        'phone' => '+86 138-0000-1111',
        'remark' => '  负责核心平台研发  ',
        'username' => 'hacked',
        'is_super_admin' => 1,
        'status' => 0,
        'dept_id' => 999,
        'role_ids' => [1, 2],
        'session_version' => 99,
    ]);
    expect($validated)->toBe([
        'nickname' => 'Alice Updated',
        'has_email' => true,
        'email' => null,
        'has_phone' => true,
        'phone' => '+86 138-0000-1111',
        'has_remark' => true,
        'remark' => '负责核心平台研发',
    ]);

    $db = new InMemoryUserConnection();
    $redis = new InMemoryRedisConnection(1764806400);
    $bus = new EventBus();
    $bus->boot([
        HttpOperationCompletedEvent::class => [
            [OperationLogListener::class, 'onOperationCompleted'],
        ],
    ]);

    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis, 900, 900, 5);
    $authService = new AuthService($store, $limiter, $bus);
    $authController = new AuthController($authService);
    $authenticator = new RedisTokenAuthenticator($store);

    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');
    $middlewares = [
        new RequestIdMiddleware(),
        new CorsMiddleware(),
        new AuthMiddleware($authenticator),
        new PermissionMiddleware(),
        new OperationAuditMiddleware($registry, $bus),
    ];

    // 构造部门、启用角色、禁用角色与两位管理员账号
    $db->depts[10] = [
        'id' => 10,
        'parent_id' => null,
        'ancestors' => '0',
        'name' => '研发中心',
        'sort' => 10,
        'status' => 1,
        'remark' => '',
        'created_at' => '2026-12-01 09:00:00',
        'updated_at' => '2026-12-01 09:00:00',
    ];
    $db->roles[21] = [
        'id' => 21,
        'code' => 'ops_engineer',
        'name' => '运维工程师',
        'data_scope' => DataScopeType::DEPT_AND_CHILD->value,
        'sort' => 10,
        'status' => 1,
        'remark' => '',
        'created_at' => '2026-12-01 09:00:00',
        'updated_at' => '2026-12-01 09:00:00',
    ];
    $db->roles[22] = [
        'id' => 22,
        'code' => 'disabled_role',
        'name' => '已停用角色',
        'data_scope' => DataScopeType::ALL->value,
        'sort' => 20,
        'status' => 0,
        'remark' => '',
        'created_at' => '2026-12-01 09:00:00',
        'updated_at' => '2026-12-01 09:00:00',
    ];

    $db->seedUser([
        'id' => 1,
        'username' => 'alice',
        'password_hash' => password_hash('Secret123!', PASSWORD_DEFAULT),
        'nickname' => 'Alice',
        'email' => 'alice@example.com',
        'phone' => '13800138000',
        'dept_id' => 10,
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
        'remark' => '初始简介',
        'last_login_at' => null,
        'last_login_ip' => null,
        'created_at' => '2026-12-01 10:00:00',
        'updated_at' => '2026-12-01 10:00:00',
    ]);
    $db->seedUser([
        'id' => 2,
        'username' => 'bob',
        'password_hash' => password_hash('BobSecret123!', PASSWORD_DEFAULT),
        'nickname' => 'Bob',
        'email' => null,
        'phone' => null,
        'dept_id' => null,
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
        'remark' => '',
        'last_login_at' => null,
        'last_login_ip' => null,
        'created_at' => '2026-12-02 10:00:00',
        'updated_at' => '2026-12-02 10:00:00',
    ]);
    $db->userRoles[] = ['user_id' => 1, 'role_id' => 21];
    $db->userRoles[] = ['user_id' => 1, 'role_id' => 22];

    $resetConn = static function () use ($db): void {
        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $db);
    };
    $dispatch = static function (Request $req, RouteObject $route, callable $action) use ($resetConn, $middlewares): array {
        $resetConn();

        return dispatchProfileRoute($req, $route, $middlewares, $action);
    };

    try {
        // 1. 匿名访问全部个人中心与会话接口均返回 401
        foreach ([
            ['GET', '/api/v1/auth/profile', 'system.auth.profile.show', static fn(Request $req) => $authController->profile($req)],
            ['PUT', '/api/v1/auth/profile', 'system.auth.profile.update', static fn(Request $req) => $authController->updateProfile($req)],
            ['GET', '/api/v1/auth/sessions', 'system.auth.sessions.index', static fn(Request $req) => $authController->sessions($req)],
            ['POST', '/api/v1/auth/sessions/revoke-others', 'system.auth.sessions.revoke-others', static fn(Request $req) => $authController->revokeOtherSessions($req)],
            ['DELETE', '/api/v1/auth/sessions/' . str_repeat('a', 32), 'system.auth.sessions.revoke', static fn(Request $req) => $authController->revokeSession($req, str_repeat('a', 32))],
        ] as [$method, $path, $routeName, $handler]) {
            $anonRes = $dispatch(
                buildProfileRequest($method, $path),
                $routes[$routeName],
                $handler
            );
            expect($anonRes['status'])->toBe(401)
                ->and($anonRes['request_id'])->not->toBeNull();
        }

        // 2. Alice 在三台设备登录，Bob 在一台设备登录
        $loginA = $dispatch(
            buildProfileRequest('POST', '/api/v1/auth/login', ['username' => 'alice', 'password' => 'Secret123!'], ['User-Agent' => 'Chrome/130 Mac'], '10.0.0.11'),
            $routes['system.auth.login'],
            static fn(Request $req) => $authController->login($req)
        );
        expect($loginA['status'])->toBe(200);
        $tokenA = (string) $loginA['body']['data']['access_token'];
        $headersA = ['Authorization' => 'Bearer ' . $tokenA];

        $redis->advanceSeconds(60);
        $loginB = $dispatch(
            buildProfileRequest('POST', '/api/v1/auth/login', ['username' => 'alice', 'password' => 'Secret123!'], ['User-Agent' => 'Safari/18 iPhone'], '10.0.0.12'),
            $routes['system.auth.login'],
            static fn(Request $req) => $authController->login($req)
        );
        $tokenB = (string) $loginB['body']['data']['access_token'];
        $headersB = ['Authorization' => 'Bearer ' . $tokenB];

        $redis->advanceSeconds(60);
        $loginC = $dispatch(
            buildProfileRequest('POST', '/api/v1/auth/login', ['username' => 'alice', 'password' => 'Secret123!'], ['User-Agent' => 'Firefox/131 Linux'], '10.0.0.13'),
            $routes['system.auth.login'],
            static fn(Request $req) => $authController->login($req)
        );
        $tokenC = (string) $loginC['body']['data']['access_token'];
        $headersC = ['Authorization' => 'Bearer ' . $tokenC];

        $loginBob = $dispatch(
            buildProfileRequest('POST', '/api/v1/auth/login', ['username' => 'bob', 'password' => 'BobSecret123!'], ['User-Agent' => 'Edge/130'], '10.0.0.20'),
            $routes['system.auth.login'],
            static fn(Request $req) => $authController->login($req)
        );
        $tokenBob = (string) $loginBob['body']['data']['access_token'];
        $bobSessionId = RedisSessionStore::deriveSessionId(hash('sha256', $tokenBob));

        // 3. GET /api/v1/auth/profile 返回完整脱敏资料与仅启用态角色
        $profileRes = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/profile', null, $headersA),
            $routes['system.auth.profile.show'],
            static fn(Request $req) => $authController->profile($req)
        );
        expect($profileRes['status'])->toBe(200)
            ->and($profileRes['request_id'])->not->toBeNull()
            ->and($profileRes['body']['code'])->toBe(0);
        /** @var array<string, mixed> $profileData */
        $profileData = $profileRes['body']['data'];
        expect($profileData['username'])->toBe('alice')
            ->and($profileData['nickname'])->toBe('Alice')
            ->and($profileData['email'])->toBe('alice@example.com')
            ->and($profileData['phone'])->toBe('13800138000')
            ->and($profileData['remark'])->toBe('初始简介')
            ->and($profileData['dept_name'])->toBe('研发中心')
            ->and($profileData['is_super_admin'])->toBeFalse()
            ->and($profileData['last_login_ip'])->toBe('10.0.0.13')
            ->and($profileData['created_at'])->not->toBeNull()
            ->and($profileData['roles'])->toHaveCount(1)
            ->and($profileData['roles'][0]['code'])->toBe('ops_engineer')
            ->and(array_key_exists('password_hash', $profileData))->toBeFalse()
            ->and(array_key_exists('session_version', $profileData))->toBeFalse();

        // 4. PUT /api/v1/auth/profile 422 校验（空 nickname、空串 email/phone、超长 remark）
        $badProfileRes = $dispatch(
            buildProfileRequest('PUT', '/api/v1/auth/profile', [
                'nickname' => '   ',
                'email' => '',
                'phone' => '',
                'remark' => str_repeat('a', 256),
            ], $headersA),
            $routes['system.auth.profile.update'],
            static fn(Request $req) => $authController->updateProfile($req)
        );
        expect($badProfileRes['status'])->toBe(422)
            ->and($badProfileRes['body']['errors'])->toHaveKeys(['nickname', 'email', 'phone', 'remark']);

        // 5. PUT /api/v1/auth/profile 成功更新、显式 null 清空、忽略夹带特权字段且不递增 session_version
        $updateRes = $dispatch(
            buildProfileRequest('PUT', '/api/v1/auth/profile', [
                'nickname' => 'Alice 工程师',
                'email' => null,
                'phone' => '13900139000',
                'remark' => '专注平台稳定性',
                'username' => 'evil_admin',
                'status' => 0,
                'dept_id' => null,
                'is_super_admin' => true,
                'role_ids' => [],
                'session_version' => 999,
            ], $headersA),
            $routes['system.auth.profile.update'],
            static fn(Request $req) => $authController->updateProfile($req)
        );
        expect($updateRes['status'])->toBe(200)
            ->and($updateRes['body']['data']['nickname'])->toBe('Alice 工程师')
            ->and($updateRes['body']['data']['email'])->toBeNull()
            ->and($updateRes['body']['data']['phone'])->toBe('13900139000')
            ->and($updateRes['body']['data']['remark'])->toBe('专注平台稳定性')
            ->and($updateRes['body']['data']['username'])->toBe('alice')
            ->and($updateRes['body']['data']['dept_id'])->toBe(10)
            ->and($updateRes['body']['data']['is_super_admin'])->toBeFalse()
            ->and($db->rows[1]['session_version'])->toBe(1)
            ->and($db->rows[1]['status'])->toBe(1);

        // 验证操作审计日志写入，且同账号其他设备（B/C）在资料更新后依然持续有效
        expect(count($db->operationLogs))->toBeGreaterThanOrEqual(1);
        $deviceBStillValid = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/profile', null, $headersB),
            $routes['system.auth.profile.show'],
            static fn(Request $req) => $authController->profile($req)
        );
        expect($deviceBStillValid['status'])->toBe(200)
            ->and($deviceBStillValid['body']['data']['nickname'])->toBe('Alice 工程师');

        // 6. 写入一条旧版本悬空会话到 Alice 的 ZSET，验证 GET /api/v1/auth/sessions 自动过滤清理并按顺序返回
        $staleTokenHash = hash('sha256', 'stale-token-plain');
        $redis->command('setex', [
            'bird:' . RedisSessionStore::tokenKey($staleTokenHash),
            3600,
            json_encode([
                'user_id' => 1,
                'session_version' => 0,
                'issued_at' => $redis->now - 500,
                'ip' => '10.0.0.99',
                'ua' => 'OldBrowser',
            ], JSON_THROW_ON_ERROR),
        ]);
        $redis->command('zadd', [
            'bird:' . RedisSessionStore::userTokensKey(1),
            (float) ($redis->now + 3600),
            $staleTokenHash,
        ]);

        $sessionsRes = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/sessions', null, $headersA),
            $routes['system.auth.sessions.index'],
            static fn(Request $req) => $authController->sessions($req)
        );
        expect($sessionsRes['status'])->toBe(200)
            ->and($sessionsRes['request_id'])->not->toBeNull();
        /** @var list<array<string, mixed>> $items */
        $items = $sessionsRes['body']['data']['items'];
        expect($items)->toHaveCount(3);

        $hashA = hash('sha256', $tokenA);
        $hashB = hash('sha256', $tokenB);
        $hashC = hash('sha256', $tokenC);
        $sidA = RedisSessionStore::deriveSessionId($hashA);
        $sidB = RedisSessionStore::deriveSessionId($hashB);
        $sidC = RedisSessionStore::deriveSessionId($hashC);

        // 排序：当前设备 A 排首位，随后按 issued_at 倒序（C > B）；不泄露原始 token_hash
        expect($items[0]['session_id'])->toBe($sidA)
            ->and($items[0]['is_current'])->toBeTrue()
            ->and($items[0]['ip'])->toBe('10.0.0.11')
            ->and($items[0]['user_agent'])->toBe('Chrome/130 Mac')
            ->and($items[0]['session_id'])->not->toBe($hashA)
            ->and($items[1]['session_id'])->toBe($sidC)
            ->and($items[1]['is_current'])->toBeFalse()
            ->and($items[2]['session_id'])->toBe($sidB)
            ->and($items[2]['is_current'])->toBeFalse();

        // 悬空旧版本成员已被清理出 ZSET
        $remainingMembers = $redis->command('zrange', ['bird:' . RedisSessionStore::userTokensKey(1), 0, -1]);
        expect($remainingMembers)->not->toContain($staleTokenHash);

        // 7. 禁止下线当前设备 -> 422；跨账号/不存在 -> 404
        $revokeSelfRes = $dispatch(
            buildProfileRequest('DELETE', '/api/v1/auth/sessions/' . $sidA, null, $headersA),
            $routes['system.auth.sessions.revoke'],
            static fn(Request $req) => $authController->revokeSession($req, $sidA)
        );
        expect($revokeSelfRes['status'])->toBe(422)
            ->and($revokeSelfRes['body']['errors'])->toHaveKey('session_id');

        $revokeBobRes = $dispatch(
            buildProfileRequest('DELETE', '/api/v1/auth/sessions/' . $bobSessionId, null, $headersA),
            $routes['system.auth.sessions.revoke'],
            static fn(Request $req) => $authController->revokeSession($req, $bobSessionId)
        );
        expect($revokeBobRes['status'])->toBe(404);

        $missingSid = str_repeat('f', 32);
        $revokeMissingRes = $dispatch(
            buildProfileRequest('DELETE', '/api/v1/auth/sessions/' . $missingSid, null, $headersA),
            $routes['system.auth.sessions.revoke'],
            static fn(Request $req) => $authController->revokeSession($req, $missingSid)
        );
        expect($revokeMissingRes['status'])->toBe(404);

        // 8. 精准下线设备 B -> 200，设备 B 立即 401，设备 A/C 与 Bob 保持有效
        $revokeBRes = $dispatch(
            buildProfileRequest('DELETE', '/api/v1/auth/sessions/' . $sidB, null, $headersA),
            $routes['system.auth.sessions.revoke'],
            static fn(Request $req) => $authController->revokeSession($req, $sidB)
        );
        expect($revokeBRes['status'])->toBe(200);

        $deviceBAfter = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/profile', null, $headersB),
            $routes['system.auth.profile.show'],
            static fn(Request $req) => $authController->profile($req)
        );
        expect($deviceBAfter['status'])->toBe(401);

        $bobAfter = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/profile', null, ['Authorization' => 'Bearer ' . $tokenBob]),
            $routes['system.auth.profile.show'],
            static fn(Request $req) => $authController->profile($req)
        );
        expect($bobAfter['status'])->toBe(200);

        // 9. 批量下线中途 DEL 失败返回 503，不得提前删除 ZSET 索引，恢复后重试应能完整下线设备 C
        $redis->failingOperations = ['del'];
        $revokeOthersFailRes = $dispatch(
            buildProfileRequest('POST', '/api/v1/auth/sessions/revoke-others', null, $headersA),
            $routes['system.auth.sessions.revoke-others'],
            static fn(Request $req) => $authController->revokeOtherSessions($req)
        );
        expect($revokeOthersFailRes['status'])->toBe(503)
            ->and($revokeOthersFailRes['request_id'])->not->toBeNull();
        $redis->failingOperations = [];

        // 故障后设备 C 仍有效且仍保留在活跃会话列表中（索引未丢失）
        $deviceCStillOnline = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/profile', null, $headersC),
            $routes['system.auth.profile.show'],
            static fn(Request $req) => $authController->profile($req)
        );
        expect($deviceCStillOnline['status'])->toBe(200);

        $sessionsAfterFailedDel = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/sessions', null, $headersA),
            $routes['system.auth.sessions.index'],
            static fn(Request $req) => $authController->sessions($req)
        );
        expect($sessionsAfterFailedDel['status'])->toBe(200)
            ->and($sessionsAfterFailedDel['body']['data']['items'])->toHaveCount(2);

        // Redis 恢复后重试一键下线其他全部设备 -> 吊销设备 C（revoked_count=1），保留设备 A 与 session_version
        $revokeOthersRes = $dispatch(
            buildProfileRequest('POST', '/api/v1/auth/sessions/revoke-others', null, $headersA),
            $routes['system.auth.sessions.revoke-others'],
            static fn(Request $req) => $authController->revokeOtherSessions($req)
        );
        expect($revokeOthersRes['status'])->toBe(200)
            ->and($revokeOthersRes['body']['data']['revoked_count'])->toBe(1)
            ->and($db->rows[1]['session_version'])->toBe(1);

        $deviceCAfter = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/profile', null, $headersC),
            $routes['system.auth.profile.show'],
            static fn(Request $req) => $authController->profile($req)
        );
        expect($deviceCAfter['status'])->toBe(401);

        // 设备 A 仍有效且仅剩自身 1 条会话；再次 revoke-others 返回 0
        $sessionsAfterOthers = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/sessions', null, $headersA),
            $routes['system.auth.sessions.index'],
            static fn(Request $req) => $authController->sessions($req)
        );
        expect($sessionsAfterOthers['status'])->toBe(200)
            ->and($sessionsAfterOthers['body']['data']['items'])->toHaveCount(1)
            ->and($sessionsAfterOthers['body']['data']['items'][0]['session_id'])->toBe($sidA);

        $revokeOthersAgain = $dispatch(
            buildProfileRequest('POST', '/api/v1/auth/sessions/revoke-others', null, $headersA),
            $routes['system.auth.sessions.revoke-others'],
            static fn(Request $req) => $authController->revokeOtherSessions($req)
        );
        expect($revokeOthersAgain['status'])->toBe(200)
            ->and($revokeOthersAgain['body']['data']['revoked_count'])->toBe(0);

        // 10. 账号被禁用后 GET 与 PUT 个人资料均返 401
        $db->rows[1]['status'] = 0;
        $store->invalidateUserContext(1);
        $disabledProfileRes = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/profile', null, $headersA),
            $routes['system.auth.profile.show'],
            static fn(Request $req) => $authController->profile($req)
        );
        expect($disabledProfileRes['status'])->toBe(401);

        $disabledUpdateRes = $dispatch(
            buildProfileRequest('PUT', '/api/v1/auth/profile', ['nickname' => 'ShouldFail'], $headersA),
            $routes['system.auth.profile.update'],
            static fn(Request $req) => $authController->updateProfile($req)
        );
        expect($disabledUpdateRes['status'])->toBe(401)
            ->and($db->rows[1]['nickname'])->toBe('Alice 工程师');

        // 11. updateProfile 行锁事务并发变更回归：鉴权通过后、FOR UPDATE 读取前账号被禁用/版本递增/删除 -> 返 401 且不写入
        $db->rows[1]['status'] = 1;
        $store->invalidateUserContext(1);

        // 11a. 并发禁用
        $hookFired = 0;
        $db->beforeSelectHook = static function (string $sql) use ($db, &$hookFired): void {
            if (str_contains($sql, 'for update')) {
                $hookFired++;
                $db->rows[1]['status'] = 0;
            }
        };
        $concurrentDisableRes = $dispatch(
            buildProfileRequest('PUT', '/api/v1/auth/profile', ['nickname' => 'ConcurrentDisable'], $headersA),
            $routes['system.auth.profile.update'],
            static fn(Request $req) => $authController->updateProfile($req)
        );
        $db->beforeSelectHook = null;
        expect($hookFired)->toBe(1)
            ->and($concurrentDisableRes['status'])->toBe(401)
            ->and($db->rows[1]['nickname'])->toBe('Alice 工程师');

        // 11b. 并发 session_version 递增（例如管理员重置密码/踢人）
        $db->rows[1]['status'] = 1;
        $store->invalidateUserContext(1);
        $hookFired = 0;
        $db->beforeSelectHook = static function (string $sql) use ($db, &$hookFired): void {
            if (str_contains($sql, 'for update')) {
                $hookFired++;
                $db->rows[1]['session_version'] = 2;
            }
        };
        $concurrentVersionRes = $dispatch(
            buildProfileRequest('PUT', '/api/v1/auth/profile', ['nickname' => 'ConcurrentVersion'], $headersA),
            $routes['system.auth.profile.update'],
            static fn(Request $req) => $authController->updateProfile($req)
        );
        $db->beforeSelectHook = null;
        expect($hookFired)->toBe(1)
            ->and($concurrentVersionRes['status'])->toBe(401)
            ->and($db->rows[1]['nickname'])->toBe('Alice 工程师');

        // 11c. 并发账号删除（异常触发事务回滚，白名单字段绝不落库）
        $db->rows[1]['session_version'] = 1;
        $store->invalidateUserContext(1);
        $hookFired = 0;
        $db->beforeSelectHook = static function (string $sql) use ($db, &$hookFired): void {
            if (str_contains($sql, 'for update')) {
                $hookFired++;
                unset($db->rows[1]);
            }
        };
        $concurrentDeleteRes = $dispatch(
            buildProfileRequest('PUT', '/api/v1/auth/profile', ['nickname' => 'ConcurrentDelete'], $headersA),
            $routes['system.auth.profile.update'],
            static fn(Request $req) => $authController->updateProfile($req)
        );
        $db->beforeSelectHook = null;
        expect($hookFired)->toBe(1)
            ->and($concurrentDeleteRes['status'])->toBe(401)
            ->and($db->rows[1]['nickname'])->toBe('Alice 工程师');
        $db->rows[1]['session_version'] = 1;
        $store->invalidateUserContext(1);

        // 12. Redis 故障 fail-closed 返回 503
        $redis->failAll = true;
        $redisDownRes = $dispatch(
            buildProfileRequest('GET', '/api/v1/auth/sessions', null, $headersA),
            $routes['system.auth.sessions.index'],
            static fn(Request $req) => $authController->sessions($req)
        );
        expect($redisDownRes['status'])->toBe(503)
            ->and($redisDownRes['request_id'])->not->toBeNull();
    } finally {
        Context::destroy();
    }
});
