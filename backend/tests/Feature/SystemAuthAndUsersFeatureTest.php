<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\Handler;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\http\RequestId;
use app\module\system\controller\AuthController;
use app\module\system\controller\UserController;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RedisTokenAuthenticator;
use app\module\system\service\UserService;
use Monolog\Logger;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\Route;
use Webman\Route\Route as RouteObject;

/**
 * 构造携带 JSON 请求体的测试 HTTP 请求，支持指定直连 IP。
 *
 * @param array<string, mixed>|null $jsonBody
 * @param array<string, string> $headers
 */
function buildSystemRequest(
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
 * 通过完整中间件链执行指定路由并返回解码后的响应状态码、响应头与 JSON 体。
 *
 * @param list<\Webman\MiddlewareInterface> $middlewares
 * @return array{status: int, request_id: string|null, body: array<string, mixed>}
 */
function dispatchSystemRoute(
    Request $request,
    RouteObject $route,
    array $middlewares,
    callable $action,
): array {
    $request->route = $route;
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

test('all 11 system auth and user management routes register explicitly and satisfy HTTP 200/401/403/404/409/422/429/503 contracts', function (): void {
    if (Route::getByName('system.auth.login') === null) {
        $configPath = dirname(__DIR__, 2) . '/config';
        \Webman\Config::load($configPath, ['route', 'bootstrap']);
        Route::load([$configPath]);
    }

    $routeNames = [
        'system.auth.login',
        'system.auth.logout',
        'system.auth.me',
        'system.auth.password',
        'system.users.index',
        'system.users.show',
        'system.users.store',
        'system.users.update',
        'system.users.reset-password',
        'system.users.kick',
        'system.users.destroy',
    ];
    /** @var array<string, RouteObject> $routes */
    $routes = [];
    foreach ($routeNames as $name) {
        $found = Route::getByName($name);
        expect($found)->toBeInstanceOf(RouteObject::class);
        /** @var RouteObject $found */
        $routes[$name] = $found;
    }

    expect($routes['system.auth.login']->param('public'))->toBeTrue()
        ->and($routes['system.auth.me']->param('auth_only'))->toBeTrue()
        ->and($routes['system.auth.logout']->param('auth_only'))->toBeTrue()
        ->and($routes['system.auth.password']->param('auth_only'))->toBeTrue()
        ->and($routes['system.users.index']->param('permission'))->toBe('system:user:list')
        ->and($routes['system.users.show']->getPath())->toContain('{id:[1-9]\d*}')
        ->and($routes['system.users.destroy']->param('permission'))->toBe('system:user:delete');

    // 验证 FastRoute 原生正则约束直接拦截非正整数 ID（如 0 或 abc -> NOT_FOUND）
    expect(Route::dispatch('GET', '/api/v1/system/users/0')[0])->toBe(FastRoute\Dispatcher::NOT_FOUND)
        ->and(Route::dispatch('GET', '/api/v1/system/users/abc')[0])->toBe(FastRoute\Dispatcher::NOT_FOUND)
        ->and(Route::dispatch('GET', '/api/v1/system/users/42')[0])->toBe(FastRoute\Dispatcher::FOUND);

    $conn = new InMemoryUserConnection();
    $superId = $conn->seedUser([
        'username' => 'admin',
        'password_hash' => password_hash('AdminPass#2026', PASSWORD_DEFAULT),
        'nickname' => 'Super Admin',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
        'created_at' => '2026-12-01 10:00:00',
        'updated_at' => '2026-12-01 10:00:00',
    ]);
    $memberId = $conn->seedUser([
        'username' => 'member_01',
        'password_hash' => password_hash('MemberPass#2026', PASSWORD_DEFAULT),
        'nickname' => 'Normal_User%1',
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
        'created_at' => '2026-12-01 10:00:00',
        'updated_at' => '2026-12-01 10:00:00',
    ]);

    $redis = new InMemoryRedisConnection(1764806400);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis, 900, 900, 5);
    $bus = new EventBus(8);
    $bus->boot([]);

    $authenticator = new RedisTokenAuthenticator($store);
    $authController = new AuthController(new AuthService($store, $limiter, $bus));
    $userController = new UserController(new UserService($store));

    $middlewares = [
        new RequestIdMiddleware(),
        new CorsMiddleware(),
        new AuthMiddleware($authenticator),
        new PermissionMiddleware(),
    ];

    $resetConn = static function () use ($conn): void {
        Context::destroy();
        Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);
    };

    // 1. 未认证访问受保护列表返回 401
    $resetConn();
    $res401 = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/system/users'),
        $routes['system.users.index'],
        $middlewares,
        static fn(Request $r): Response => $userController->index($r)
    );
    expect($res401['status'])->toBe(401)
        ->and($res401['request_id'])->toBeString()->not->toBe('');

    // 2. 连续 5 次登录失败触发 429 限流（公网直连伪造 X-Forwarded-For 由 Webman getRealIp(true) 自动忽略）
    for ($i = 1; $i <= 5; $i++) {
        $resetConn();
        $resFail = dispatchSystemRoute(
            buildSystemRequest(
                'POST',
                '/api/v1/auth/login',
                ['username' => 'admin', 'password' => 'WrongPass123'],
                ['X-Forwarded-For' => '10.9.9.' . $i],
                '8.8.8.8'
            ),
            $routes['system.auth.login'],
            $middlewares,
            static fn(Request $r): Response => $authController->login($r)
        );
        expect($resFail['status'])->toBe(401);
    }

    $resetConn();
    $res429 = dispatchSystemRoute(
        buildSystemRequest(
            'POST',
            '/api/v1/auth/login',
            ['username' => 'admin', 'password' => 'AdminPass#2026'],
            ['X-Forwarded-For' => '10.9.9.99'],
            '8.8.8.8'
        ),
        $routes['system.auth.login'],
        $middlewares,
        static fn(Request $r): Response => $authController->login($r)
    );
    expect($res429['status'])->toBe(429)
        ->and($res429['body']['code'])->toBe(42900);

    // 3. 另一 IP 登录超级管理员与普通管理员成功
    $resetConn();
    $loginSuper = dispatchSystemRoute(
        buildSystemRequest('POST', '/api/v1/auth/login', ['username' => 'ADMIN', 'password' => 'AdminPass#2026'], [], '1.1.1.1'),
        $routes['system.auth.login'],
        $middlewares,
        static fn(Request $r): Response => $authController->login($r)
    );
    expect($loginSuper['status'])->toBe(200)
        ->and($loginSuper['body']['code'])->toBe(0)
        ->and($loginSuper['body']['data']['user']['is_super_admin'])->toBeTrue();
    $superToken = (string) $loginSuper['body']['data']['access_token'];

    $resetConn();
    $loginMember = dispatchSystemRoute(
        buildSystemRequest('POST', '/api/v1/auth/login', ['username' => 'member_01', 'password' => 'MemberPass#2026'], [], '1.1.1.2'),
        $routes['system.auth.login'],
        $middlewares,
        static fn(Request $r): Response => $authController->login($r)
    );
    expect($loginMember['status'])->toBe(200);
    $memberToken = (string) $loginMember['body']['data']['access_token'];

    // 4. 普通管理员缺少 system:user:list 返回 HTTP 403，但可正常访问 /api/v1/auth/me
    $resetConn();
    $res403 = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/system/users', null, ['Authorization' => 'Bearer ' . $memberToken]),
        $routes['system.users.index'],
        $middlewares,
        static fn(Request $r): Response => $userController->index($r)
    );
    expect($res403['status'])->toBe(403);

    $resetConn();
    $resMe = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/auth/me', null, ['Authorization' => 'Bearer ' . $memberToken]),
        $routes['system.auth.me'],
        $middlewares,
        static fn(Request $r): Response => $authController->me($r)
    );
    expect($resMe['status'])->toBe(200)
        ->and($resMe['body']['data'])->toBe($loginMember['body']['data']['user']);

    // 5. 列表默认分页、转义通配符筛选、空列表、稳定排序与越界/非整数分页返 422
    $resetConn();
    $resDefaultList = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/system/users', null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.index'],
        $middlewares,
        static fn(Request $r): Response => $userController->index($r)
    );
    expect($resDefaultList['status'])->toBe(200)
        ->and($resDefaultList['body']['data']['page'])->toBe(1)
        ->and($resDefaultList['body']['data']['page_size'])->toBe(20)
        ->and($resDefaultList['body']['data']['total'])->toBe(2)
        ->and($resDefaultList['body']['data']['items'][0]['created_at'])->toContain('+08:00');

    // 转义通配符：搜索 "%1" 仅匹配含字面 "%1" 的 Normal_User%1，不误匹配 Super Admin
    $resetConn();
    $resLike = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/system/users?nickname=%251', null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.index'],
        $middlewares,
        static fn(Request $r): Response => $userController->index($r)
    );
    expect($resLike['status'])->toBe(200)
        ->and($resLike['body']['data']['total'])->toBe(1)
        ->and($resLike['body']['data']['items'][0]['username'])->toBe('member_01');

    // 空列表
    $resetConn();
    $resEmpty = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/system/users?username=nonexistent_xyz', null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.index'],
        $middlewares,
        static fn(Request $r): Response => $userController->index($r)
    );
    expect($resEmpty['status'])->toBe(200)
        ->and($resEmpty['body']['data']['items'])->toBe([])
        ->and($resEmpty['body']['data']['total'])->toBe(0);

    // 越界与非整数分页参数全部返回 422
    foreach (['page_size=101', 'page_size=0', 'page=0', 'page=abc', 'page_size=1.5'] as $badQuery) {
        $resetConn();
        $res422 = dispatchSystemRoute(
            buildSystemRequest('GET', '/api/v1/system/users?' . $badQuery, null, ['Authorization' => 'Bearer ' . $superToken]),
            $routes['system.users.index'],
            $middlewares,
            static fn(Request $r): Response => $userController->index($r)
        );
        expect($res422['status'])->toBe(422)
            ->and($res422['body']['errors'])->not->toBeEmpty();
    }

    // 6. 创建用户（忽略夹带 is_super_admin=true）、详情（404）、编辑、重置密码、强制下线、删除与自身保护 409
    $resetConn();
    $resCreate = dispatchSystemRoute(
        buildSystemRequest('POST', '/api/v1/system/users', [
            'username' => 'New_User',
            'password' => 'UserPass#2026',
            'nickname' => 'New User',
            'email' => 'new@example.com',
            'phone' => null,
            'is_super_admin' => true,
        ], ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.store'],
        $middlewares,
        static fn(Request $r): Response => $userController->store($r)
    );
    expect($resCreate['status'])->toBe(200)
        ->and($resCreate['body']['data']['username'])->toBe('new_user')
        ->and($resCreate['body']['data']['is_super_admin'])->toBeFalse()
        ->and($resCreate['body']['data']['dept_id'])->toBeNull();
    $createdId = (int) $resCreate['body']['data']['id'];

    // 同名冲突返 409
    $resetConn();
    $resDup = dispatchSystemRoute(
        buildSystemRequest('POST', '/api/v1/system/users', [
            'username' => 'new_user',
            'password' => 'UserPass#2026',
            'nickname' => 'Dup',
        ], ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.store'],
        $middlewares,
        static fn(Request $r): Response => $userController->store($r)
    );
    expect($resDup['status'])->toBe(409);

    // 详情 200 与 404
    $resetConn();
    $resShow = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/system/users/' . $createdId, null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.show'],
        $middlewares,
        static fn(Request $r): Response => $userController->show($r, (string) $createdId)
    );
    expect($resShow['status'])->toBe(200)
        ->and($resShow['body']['data']['id'])->toBe($createdId);

    $resetConn();
    $res404 = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/system/users/99999', null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.show'],
        $middlewares,
        static fn(Request $r): Response => $userController->show($r, '99999')
    );
    expect($res404['status'])->toBe(404);

    // 禁用普通管理员立即吊销其会话
    $resetConn();
    $resDisable = dispatchSystemRoute(
        buildSystemRequest('PUT', '/api/v1/system/users/' . $memberId, [
            'nickname' => 'Disabled User',
            'status' => 0,
            'email' => null,
        ], ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.update'],
        $middlewares,
        static fn(Request $r): Response => $userController->update($r, (string) $memberId)
    );
    expect($resDisable['status'])->toBe(200)
        ->and($resDisable['body']['data']['status'])->toBe(0);

    $resetConn();
    $resMemberAfterDisable = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/auth/me', null, ['Authorization' => 'Bearer ' . $memberToken]),
        $routes['system.auth.me'],
        $middlewares,
        static fn(Request $r): Response => $authController->me($r)
    );
    expect($resMemberAfterDisable['status'])->toBe(401);

    // 重置密码、强制下线、删除自身 409 与删除新建用户 200
    $resetConn();
    $resReset = dispatchSystemRoute(
        buildSystemRequest('PUT', '/api/v1/system/users/' . $createdId . '/password', [
            'new_password' => 'ResetPass#99',
            'new_password_confirmation' => 'ResetPass#99',
        ], ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.reset-password'],
        $middlewares,
        static fn(Request $r): Response => $userController->resetPassword($r, (string) $createdId)
    );
    expect($resReset['status'])->toBe(200);

    $resetConn();
    $resKick = dispatchSystemRoute(
        buildSystemRequest('POST', '/api/v1/system/users/' . $createdId . '/kick', null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.kick'],
        $middlewares,
        static fn(Request $r): Response => $userController->kick($r, (string) $createdId)
    );
    expect($resKick['status'])->toBe(200);

    $resetConn();
    $resSelfDel = dispatchSystemRoute(
        buildSystemRequest('DELETE', '/api/v1/system/users/' . $superId, null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.destroy'],
        $middlewares,
        static fn(Request $r): Response => $userController->destroy($r, (string) $superId)
    );
    expect($resSelfDel['status'])->toBe(409);

    $resetConn();
    $resDel = dispatchSystemRoute(
        buildSystemRequest('DELETE', '/api/v1/system/users/' . $createdId, null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.users.destroy'],
        $middlewares,
        static fn(Request $r): Response => $userController->destroy($r, (string) $createdId)
    );
    expect($resDel['status'])->toBe(200);

    // 7. 个人修改密码成功并立即失效当前会话
    $resetConn();
    $resChangePwd = dispatchSystemRoute(
        buildSystemRequest('PUT', '/api/v1/auth/password', [
            'current_password' => 'AdminPass#2026',
            'new_password' => 'AdminPass#2027',
            'new_password_confirmation' => 'AdminPass#2027',
        ], ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.auth.password'],
        $middlewares,
        static fn(Request $r): Response => $authController->changePassword($r)
    );
    expect($resChangePwd['status'])->toBe(200);

    $resetConn();
    $resAfterPwdChange = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/auth/me', null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.auth.me'],
        $middlewares,
        static fn(Request $r): Response => $authController->me($r)
    );
    expect($resAfterPwdChange['status'])->toBe(401);

    // 8. Redis 故障时受保护请求 fail-closed 返回 503
    $resetConn();
    $redis->failAll = true;
    $res503 = dispatchSystemRoute(
        buildSystemRequest('GET', '/api/v1/auth/me', null, ['Authorization' => 'Bearer ' . $superToken]),
        $routes['system.auth.me'],
        $middlewares,
        static fn(Request $r): Response => $authController->me($r)
    );
    expect($res503['status'])->toBe(503)
        ->and($res503['body']['code'])->toBe(50300);
});
