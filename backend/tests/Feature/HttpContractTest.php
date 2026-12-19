<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\auth\DataScopeGuard;
use app\common\auth\DenyAllAuthenticator;
use app\common\exception\ForbiddenException;
use app\common\exception\Handler;
use app\common\http\FallbackHandler;
use app\common\http\HealthController;
use app\common\http\JsonResponder;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\http\RequestId;
use Monolog\Logger;
use Webman\Config;
use Webman\Context;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;
use Webman\Route;
use Webman\Route\Route as RouteObject;

beforeEach(function (): void {
    Context::destroy();
    putenv('CORS_ALLOWED_ORIGINS');
});

afterEach(function (): void {
    Context::destroy();
    putenv('CORS_ALLOWED_ORIGINS');
});

/**
 * @param list<MiddlewareInterface> $middlewares
 */
function runPipeline(
    Request $request,
    array $middlewares,
    callable $destination,
    bool $debug = false,
): Response {
    $handler = new Handler(new Logger('test'), $debug);

    $next = $destination;
    for ($i = count($middlewares) - 1; $i >= 0; $i--) {
        $middleware = $middlewares[$i];
        $currentNext = $next;
        $next = static function (Request $req) use ($middleware, $currentNext): Response {
            return $middleware->process($req, $currentNext);
        };
    }

    try {
        /** @var Response $response */
        $response = $next($request);

        return $response;
    } catch (Throwable $e) {
        return $handler->render($request, $e);
    }
}

function buildRawRequest(string $method, string $path, array $headers = []): Request
{
    $raw = "{$method} {$path} HTTP/1.1\r\nHost: localhost\r\n";
    foreach ($headers as $name => $value) {
        $raw .= "{$name}: {$value}\r\n";
    }
    $raw .= "\r\n";

    return new Request($raw);
}

test('default Webman route is disabled and health route plus fallback return expected HTTP codes', function (): void {
    $configPath = dirname(__DIR__, 2) . '/config';
    Config::load($configPath, ['route', 'bootstrap']);
    Route::load([$configPath]);

    expect(Route::isDefaultRouteDisabled())->toBeTrue();

    $healthRoute = Route::getByName('common.health');
    expect($healthRoute)->toBeInstanceOf(RouteObject::class)
        ->and($healthRoute?->param('public'))->toBeTrue()
        ->and((clone $healthRoute)->param('public'))->toBeTrue();

    $fallbackRoute = (new RouteObject([], '', [FallbackHandler::class, 'handle']))
        ->setParams(['public' => true]);

    $middlewares = [
        new RequestIdMiddleware(),
        new CorsMiddleware(),
        new AuthMiddleware(new DenyAllAuthenticator()),
        new PermissionMiddleware(),
    ];

    // 1. Public health probe succeeds without auth
    $healthReq = buildRawRequest('GET', '/api/v1/health', ['X-Request-Id' => 'req-health-200-01']);
    $healthReq->route = $healthRoute;
    $healthRes = runPipeline($healthReq, $middlewares, static fn(Request $r): Response => (new HealthController())->check($r));
    /** @var array<string, mixed> $healthBody */
    $healthBody = json_decode((string) $healthRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($healthRes->getStatusCode())->toBe(200)
        ->and($healthRes->getHeader(RequestId::HEADER))->toBe('req-health-200-01')
        ->and($healthBody['code'])->toBe(0)
        ->and($healthBody['msg'])->toBe('ok')
        ->and($healthBody['data']['status'])->toBe('ok')
        ->and($healthBody['data']['timestamp'])->toContain('+08:00');

    // 2. Unregistered default controller path returns real HTTP 404 (not 200 or 500)
    Context::destroy();
    $notFoundReq = buildRawRequest('GET', '/index/index', ['Accept' => 'application/json']);
    $notFoundReq->route = $fallbackRoute;
    $notFoundRes = runPipeline($notFoundReq, $middlewares, static fn(Request $r): Response => FallbackHandler::handle($r));
    /** @var array<string, mixed> $notFoundBody */
    $notFoundBody = json_decode((string) $notFoundRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($notFoundRes->getStatusCode())->toBe(404)
        ->and($notFoundRes->getHeader(RequestId::HEADER))->toBeString()->not->toBe('')
        ->and($notFoundBody['code'])->toBe(40400)
        ->and($notFoundBody['data'])->toBeNull();

    // 3. Unsupported method on registered path returns real HTTP 405
    Context::destroy();
    $methodNotAllowedReq = buildRawRequest('POST', '/api/v1/health');
    $methodNotAllowedReq->route = $fallbackRoute;
    $methodNotAllowedRes = runPipeline($methodNotAllowedReq, $middlewares, static fn(Request $r): Response => FallbackHandler::handle($r));
    /** @var array<string, mixed> $methodBody */
    $methodBody = json_decode((string) $methodNotAllowedRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($methodNotAllowedRes->getStatusCode())->toBe(405)
        ->and($methodNotAllowedRes->getHeader(RequestId::HEADER))->toBeString()->not->toBe('')
        ->and($methodBody['code'])->toBe(40500);
});

test('protected routes enforce deny-by-default 401, permission 403, and isolate AuthContext across consecutive requests', function (): void {
    $protectedRoute = (new RouteObject(['GET'], '/api/v1/system/users', static fn(): Response => JsonResponder::success()))
        ->setParams(['permission' => 'system:user:list']);

    // 1. Default DenyAllAuthenticator yields 401
    $unauthMiddlewares = [
        new RequestIdMiddleware(),
        new AuthMiddleware(new DenyAllAuthenticator()),
        new PermissionMiddleware(),
    ];
    $reqUnauth = buildRawRequest('GET', '/api/v1/system/users');
    $reqUnauth->route = $protectedRoute;
    $resUnauth = runPipeline($reqUnauth, $unauthMiddlewares, static fn(): Response => JsonResponder::success(['ok' => true]));
    expect($resUnauth->getStatusCode())->toBe(401);

    // 2. Authenticated user lacking permission yields 403
    Context::destroy();
    $stubAuth = new class implements AuthenticatorInterface {
        public function authenticate(Request $request): AuthContext
        {
            $user = (string) ($request->header('X-Test-User') ?? '1');
            $perms = $user === '2' ? ['system:user:list'] : ['system:role:list'];

            return new AuthContext((int) $user, $perms, ['dept_ids' => [10]]);
        }
    };

    $authMiddlewares = [
        new RequestIdMiddleware(),
        new AuthMiddleware($stubAuth),
        new PermissionMiddleware(),
    ];

    $reqForbidden = buildRawRequest('GET', '/api/v1/system/users', ['X-Test-User' => '1']);
    $reqForbidden->route = $protectedRoute;
    $resForbidden = runPipeline($reqForbidden, $authMiddlewares, static fn(): Response => JsonResponder::success());
    expect($resForbidden->getStatusCode())->toBe(403);

    // 3. Consecutive requests isolate AuthContext cleanly (User 1 -> User 2)
    Context::destroy();
    $reqUser2 = buildRawRequest('GET', '/api/v1/system/users', ['X-Test-User' => '2']);
    $reqUser2->route = $protectedRoute;
    $resUser2 = runPipeline($reqUser2, $authMiddlewares, static function (): Response {
        $ctx = AuthContext::current();

        return JsonResponder::success(['uid' => $ctx?->userId()]);
    });
    /** @var array<string, mixed> $bodyUser2 */
    $bodyUser2 = json_decode((string) $resUser2->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($resUser2->getStatusCode())->toBe(200)
        ->and($bodyUser2['data']['uid'])->toBe(2);

    // 4. Non-public route missing permission metadata denies by default with HTTP 403
    Context::destroy();
    $unconfiguredRoute = new RouteObject(['GET'], '/api/v1/system/unconfigured', static fn(): Response => JsonResponder::success());
    $reqUnconfigured = buildRawRequest('GET', '/api/v1/system/unconfigured', ['X-Test-User' => '2']);
    $reqUnconfigured->route = $unconfiguredRoute;
    $resUnconfigured = runPipeline($reqUnconfigured, $authMiddlewares, static fn(): Response => JsonResponder::success(['leaked' => true]));
    expect($resUnconfigured->getStatusCode())->toBe(403);

    // 5. Explicit auth_only route permits authenticated user and rejects unauthenticated (401)
    Context::destroy();
    $meRoute = (new RouteObject(['GET'], '/api/v1/auth/me', static fn(): Response => JsonResponder::success()))
        ->setParams(['auth_only' => true]);
    $reqMeAuth = buildRawRequest('GET', '/api/v1/auth/me', ['X-Test-User' => '1']);
    $reqMeAuth->route = $meRoute;
    $resMeAuth = runPipeline($reqMeAuth, $authMiddlewares, static fn(): Response => JsonResponder::success(['ok' => true]));
    expect($resMeAuth->getStatusCode())->toBe(200);

    Context::destroy();
    $reqMeUnauth = buildRawRequest('GET', '/api/v1/auth/me');
    $reqMeUnauth->route = $meRoute;
    $resMeUnauth = runPipeline($reqMeUnauth, $unauthMiddlewares, static fn(): Response => JsonResponder::success(['ok' => true]));
    expect($resMeUnauth->getStatusCode())->toBe(401);
});

test('FallbackHandler follows real FastRoute constraints, optional parameters, and escaped static literals', function (): void {
    $configPath = dirname(__DIR__, 2) . '/config';
    // 跳过 container 防止覆盖前面已装配好的 RouteMeta 单例
    Config::load($configPath, ['route', 'bootstrap', 'container']);

    // Build an isolated FastRoute dispatcher containing constrained, dotted, and optional routes
    $routeRef = new ReflectionClass(Route::class);
    $dispatcherProp = $routeRef->getProperty('dispatcher');
    $previousDispatcher = $dispatcherProp->getValue();

    $dispatcher = FastRoute\simpleDispatcher(static function (FastRoute\RouteCollector $r): void {
        $r->addRoute('GET', '/api/v1/audit-users/{id:\d+}', ['callback' => 'ok']);
        $r->addRoute('GET', '/api/v1/audit-file.json', ['callback' => 'ok']);
        $r->addRoute('GET', '/api/v1/audit-items[/{id:\d+}]', ['callback' => 'ok']);
    });
    $dispatcherProp->setValue(null, $dispatcher);

    try {
        $fallbackRoute = (new RouteObject([], '', [FallbackHandler::class, 'handle']))
            ->setParams(['public' => true]);
        $middlewares = [
            new RequestIdMiddleware(),
            new AuthMiddleware(new DenyAllAuthenticator()),
            new PermissionMiddleware(),
        ];

        $cases = [
            // Regex constraint violated -> 404 (not 405)
            ['POST', '/api/v1/audit-users/abc', 404],
            // Regex constraint satisfied but wrong method -> 405
            ['POST', '/api/v1/audit-users/123', 405],
            // Static dot escaped properly -> fileXjson does NOT match file.json -> 404
            ['POST', '/api/v1/audit-fileXjson', 404],
            // Exact dotted static path with wrong method -> 405
            ['POST', '/api/v1/audit-file.json', 405],
            // Optional segment invalid -> 404; valid with wrong method -> 405
            ['POST', '/api/v1/audit-items/notnum', 404],
            ['POST', '/api/v1/audit-items/42', 405],
            ['POST', '/api/v1/audit-items', 405],
        ];

        foreach ($cases as [$method, $path, $expectedStatus]) {
            Context::destroy();
            $req = buildRawRequest($method, $path, ['Accept' => 'application/json']);
            $req->route = $fallbackRoute;
            $res = runPipeline($req, $middlewares, static fn(Request $r): Response => FallbackHandler::handle($r));
            expect($res->getStatusCode())->toBe($expectedStatus)
                ->and($res->getHeader(RequestId::HEADER))->toBeString()->not->toBe('');
        }
    } finally {
        $dispatcherProp->setValue(null, $previousDispatcher);
    }
});

test('DataScopeGuard enforces owner, department scope, super admin, applyToQuery, and assertDeptAllowed boundaries', function (): void {
    $member = new AuthContext(10, ['system:user:list'], ['all' => false, 'self_only' => false, 'dept_ids' => [3, 4]]);
    $selfOnly = new AuthContext(10, ['system:user:list'], ['all' => false, 'self_only' => true, 'dept_ids' => []]);
    $allScope = new AuthContext(20, ['system:user:list'], ['all' => true, 'self_only' => false, 'dept_ids' => []]);
    $superAdmin = new AuthContext(1, [], [], true);

    // 1. assertOwnerOrScope 单条资源校验
    DataScopeGuard::assertOwnerOrScope($member, 10);
    DataScopeGuard::assertOwnerOrScope($member, 99, 4);
    DataScopeGuard::assertOwnerOrScope($allScope, 99, 999);
    DataScopeGuard::assertOwnerOrScope($superAdmin, 99, 999);
    expect(static fn() => DataScopeGuard::assertOwnerOrScope($member, 99, 5))
        ->toThrow(ForbiddenException::class);
    expect(static fn() => DataScopeGuard::assertOwnerOrScope($selfOnly, 99, 3))
        ->toThrow(ForbiddenException::class);

    // 2. assertDeptAllowed 写入目标部门校验
    DataScopeGuard::assertDeptAllowed($superAdmin, null);
    DataScopeGuard::assertDeptAllowed($allScope, null);
    DataScopeGuard::assertDeptAllowed($member, 3);
    expect(static fn() => DataScopeGuard::assertDeptAllowed($member, 5))
        ->toThrow(ForbiddenException::class);
    expect(static fn() => DataScopeGuard::assertDeptAllowed($member, null))
        ->toThrow(ForbiddenException::class);
    expect(static fn() => DataScopeGuard::assertDeptAllowed($selfOnly, 3))
        ->toThrow(ForbiddenException::class);

    // 3. applyToQuery SQL 条件生成验证（覆盖 ALL / 部门并集+本人分组 / 仅本人）
    $conn = new Tests\Support\InMemoryUserConnection();

    $qAll = $conn->table('sys_user')->select(['id']);
    DataScopeGuard::applyToQuery($qAll, $allScope);
    expect($qAll->toSql())->not->toContain('where');

    $qDept = $conn->table('sys_user')->select(['id']);
    DataScopeGuard::applyToQuery($qDept, $member, 'dept_id', 'id');
    expect($qDept->toSql())->toContain('(`dept_id` in (?, ?) or `id` = ?)')
        ->and($qDept->getBindings())->toBe([3, 4, 10]);

    $qSelf = $conn->table('sys_user')->select(['id']);
    DataScopeGuard::applyToQuery($qSelf, $selfOnly, 'dept_id', 'id');
    expect($qSelf->toSql())->toContain('where `id` = ?')
        ->and($qSelf->getBindings())->toBe([10]);
});

test('CorsMiddleware remains silent by default and exposes X-Request-Id when origin is allowlisted', function (): void {
    $healthRoute = (new RouteObject(['GET'], '/api/v1/health', [HealthController::class, 'check']))
        ->setParams(['public' => true]);
    $middlewares = [
        new RequestIdMiddleware(),
        new CorsMiddleware(),
        new AuthMiddleware(new DenyAllAuthenticator()),
        new PermissionMiddleware(),
    ];

    // Without CORS_ALLOWED_ORIGINS, no wildcard CORS headers emitted
    $noCorsReq = buildRawRequest('GET', '/api/v1/health', ['Origin' => 'http://localhost:3000']);
    $noCorsReq->route = $healthRoute;
    $noCorsRes = runPipeline($noCorsReq, $middlewares, static fn(Request $r): Response => (new HealthController())->check($r));
    expect($noCorsRes->getHeader('Access-Control-Allow-Origin'))->toBeNull();

    // With explicit CORS_ALLOWED_ORIGINS, OPTIONS preflight and actual request expose X-Request-Id
    Context::destroy();
    putenv('CORS_ALLOWED_ORIGINS=http://localhost:3000,https://admin.example.com');

    $preflightReq = buildRawRequest('OPTIONS', '/api/v1/health', ['Origin' => 'http://localhost:3000']);
    $preflightRes = runPipeline($preflightReq, $middlewares, static fn(): Response => JsonResponder::success());

    expect($preflightRes->getStatusCode())->toBe(204)
        ->and($preflightRes->getHeader('Access-Control-Allow-Origin'))->toBe('http://localhost:3000')
        ->and($preflightRes->getHeader('Access-Control-Allow-Headers'))->toContain('Authorization')
        ->and($preflightRes->getHeader('Access-Control-Allow-Headers'))->toContain('X-Request-Id')
        ->and($preflightRes->getHeader('Access-Control-Allow-Headers'))->toContain('Accept-Language')
        ->and($preflightRes->getHeader('Access-Control-Expose-Headers'))->toBe('X-Request-Id, Content-Language')
        ->and($preflightRes->getHeader(RequestId::HEADER))->toBeString()->not->toBe('');

    Context::destroy();
    $corsReq = buildRawRequest('GET', '/api/v1/health', ['Origin' => 'http://localhost:3000']);
    $corsReq->route = $healthRoute;
    $corsRes = runPipeline($corsReq, $middlewares, static fn(Request $r): Response => (new HealthController())->check($r));

    expect($corsRes->getStatusCode())->toBe(200)
        ->and($corsRes->getHeader('Access-Control-Allow-Origin'))->toBe('http://localhost:3000')
        ->and($corsRes->getHeader('Access-Control-Expose-Headers'))->toBe('X-Request-Id, Content-Language');
});
