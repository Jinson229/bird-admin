<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\database\BaseTable;
use app\common\exception\AuthException;
use app\common\exception\Handler;
use app\common\exception\ServiceUnavailableException;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\OperationAuditMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\module\ModuleRegistry;
use app\module\ops\controller\LoginLogController;
use app\module\ops\controller\OperationLogController;
use app\module\ops\controller\ServerMonitorController;
use app\module\ops\service\ServerMonitorService;
use Monolog\Logger;
use Tests\Support\InMemoryUserConnection;
use Webman\App;
use Webman\Config;
use Webman\Context;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\Middleware;
use Webman\Route;

test('ops module boots in DAG order after system, registers 5 read-only routes, enforces 401/403/404/422/503 vs post-auth 200 degraded probe via real Webman App::getCallback()', function (): void {
    Context::destroy();
    $conn = new InMemoryUserConnection();
    $conn->seedUser(['id' => 1, 'username' => 'admin', 'nickname' => '超管', 'status' => 1, 'is_super_admin' => 1]);
    $conn->seedLoginLog([
        'id' => 1,
        'user_id' => 1,
        'username' => 'admin',
        'action' => 'login',
        'status' => 1,
        'user_agent' => 'HiddenInListUA/1.0',
        'request_id' => 'req-lg-1',
        'created_at' => '2026-12-07 10:00:00',
    ]);
    $conn->seedOperationLog([
        'id' => 1,
        'user_id' => 1,
        'username' => 'admin',
        'method' => 'POST',
        'path' => '/api/v1/system/users',
        'route_name' => 'system.users.store',
        'permission_code' => 'system:user:create',
        'action_label' => '新建管理员',
        'request_query' => '{"q":"1"}',
        'request_body' => '{"username":"u2","password":"***"}',
        'http_status' => 200,
        'response_code' => 0,
        'error_message' => '',
        'duration_ms' => 12,
        'user_agent' => 'HiddenInListOpUA/1.0',
        'request_id' => 'req-op-1',
        'created_at' => '2026-12-07 10:01:00',
    ]);

    // 1. 验证 ModuleRegistry 完整启动并按 DAG 拓扑序先加载 system 再加载 ops，同时预解析 system #[AuditLog]
    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 2) . '/app/module');
    $moduleNames = array_map(static fn(array $m): string => $m['name'], $registry->orderedModules());
    expect(array_search('system', $moduleNames, true))
        ->toBeLessThan(array_search('ops', $moduleNames, true));

    if (Route::getRoutes() === []) {
        Route::load([dirname(__DIR__, 2) . '/config/route.php']);
    }
    if (Route::getByName('ops.login_logs.index') === null) {
        $registry->registerRoutes();
    } else {
        $registry->preloadRegisteredRoutesAuditLogs();
    }

    $opsRoutes = [];
    foreach (Route::getRoutes() as $r) {
        if (str_starts_with($r->getPath(), '/api/v1/ops/')) {
            $opsRoutes[$r->getPath()] = $r;
        }
    }
    expect($opsRoutes)->toHaveCount(5)
        ->and($opsRoutes['/api/v1/ops/login-logs']->param('permission'))->toBe('ops:login-log:list')
        ->and($opsRoutes['/api/v1/ops/login-logs/{id:[1-9]\d*}']->param('permission'))->toBe('ops:login-log:view')
        ->and($opsRoutes['/api/v1/ops/operation-logs']->param('permission'))->toBe('ops:operation-log:list')
        ->and($opsRoutes['/api/v1/ops/operation-logs/{id:[1-9]\d*}']->param('permission'))->toBe('ops:operation-log:view')
        ->and($opsRoutes['/api/v1/ops/server']->param('permission'))->toBe('ops:server:view');

    // 验证启动期预解析了 system 控制器的 #[AuditLog]
    expect($registry->hasPreloadedAuditLog(\app\module\system\controller\AuthController::class, 'login'))->toBeTrue()
        ->and($registry->auditLogFor(\app\module\system\controller\AuthController::class, 'login')?->isEnabled())->toBeFalse()
        ->and($registry->auditLogFor(\app\module\system\controller\UserController::class, 'resetPassword')?->shouldRecordBody())->toBeFalse();

    // 2. 通过真实 Webman App::getCallback() 执行全链请求验证 401/403/404/422/503 与认证后探针降级 200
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

    $degradedMonitorCtrl = new ServerMonitorController(new ServerMonitorService(
        null,
        dirname(__DIR__, 2),
        static function (): string {
            throw new RuntimeException('MySQL probe timeout');
        },
        static fn(): string => '7.2.4'
    ));

    $stubAuth = new class implements AuthenticatorInterface {
        public function authenticate(Request $request): AuthContext
        {
            $mode = (string) ($request->header('X-Auth-Mode') ?? 'none');

            return match ($mode) {
                '503' => throw new ServiceUnavailableException('Auth store unavailable'),
                'list_only' => new AuthContext(2, ['ops:login-log:list', 'ops:operation-log:list'], [], false),
                'full' => new AuthContext(1, [
                    'ops:login-log:list',
                    'ops:login-log:view',
                    'ops:operation-log:list',
                    'ops:operation-log:view',
                    'ops:server:view',
                ], [], false),
                default => throw new AuthException('Authentication required'),
            };
        }
    };

    $customContainer = new class ($stubAuth, $registry, $degradedMonitorCtrl) extends \Webman\Container {
        private AuthenticatorInterface $auth;

        private ModuleRegistry $registry;

        private ServerMonitorController $monitorCtrl;

        public function __construct(AuthenticatorInterface $auth, ModuleRegistry $registry, ServerMonitorController $monitorCtrl)
        {
            $this->auth = $auth;
            $this->registry = $registry;
            $this->monitorCtrl = $monitorCtrl;
        }

        public function get(string $name): mixed
        {
            return match ($name) {
                RequestIdMiddleware::class => new RequestIdMiddleware(),
                AuthMiddleware::class => new AuthMiddleware($this->auth),
                OperationAuditMiddleware::class => new OperationAuditMiddleware($this->registry),
                PermissionMiddleware::class => new PermissionMiddleware(),
                ServerMonitorController::class => $this->monitorCtrl,
                default => parent::get($name),
            };
        }

        public function make(string $name, array $constructor = []): mixed
        {
            return match ($name) {
                Handler::class => new Handler(new Logger('test'), false),
                ServerMonitorController::class => $this->monitorCtrl,
                LoginLogController::class => new LoginLogController(),
                OperationLogController::class => new OperationLogController(),
                default => parent::make($name, $constructor),
            };
        }
    };

    try {
        $requestClassProp->setValue(null, \support\Request::class);
        $loggerProp->setValue(null, new Logger('test'));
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

        $callRoute = static function (string $routeKey, string $uri, string $authMode, array $routeArgs = []) use ($opsRoutes, $conn): Response {
            Context::destroy();
            Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);
            $route = $opsRoutes[$routeKey];
            /** @var array{0: string, 1: string} $cb */
            $cb = $route->getCallback();
            $callback = App::getCallback('', '', $cb, $routeArgs, true, $route);
            $request = new Request("GET {$uri} HTTP/1.1\r\nHost: localhost\r\nX-Auth-Mode: {$authMode}\r\n\r\n");
            $request->controller = $cb[0];
            $request->action = $cb[1];
            $request->route = $route;

            /** @var Response $res */
            $res = $callback($request);

            return $res;
        };

        // 401 未认证 / 503 认证阶段存储故障 fail-closed / 403 无权
        expect($callRoute('/api/v1/ops/server', '/api/v1/ops/server', 'none')->getStatusCode())->toBe(401)
            ->and($callRoute('/api/v1/ops/server', '/api/v1/ops/server', '503')->getStatusCode())->toBe(503)
            ->and($callRoute('/api/v1/ops/server', '/api/v1/ops/server', 'list_only')->getStatusCode())->toBe(403);

        // 认证通过后探针故障降级返回 200（mysql=error, redis=ok）
        $serverRes = $callRoute('/api/v1/ops/server', '/api/v1/ops/server', 'full');
        /** @var array{code: int, data: array<string, mixed>} $serverBody */
        $serverBody = json_decode((string) $serverRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);
        expect($serverRes->getStatusCode())->toBe(200)
            ->and($serverRes->getHeader('X-Request-Id'))->not->toBeNull()
            ->and($serverBody['data']['dependencies']['mysql']['status'])->toBe('error')
            ->and($serverBody['data']['dependencies']['redis']['status'])->toBe('ok');

        // 仅持 list 权限可查摘要（不含 request_body/error_message/user_agent），查详情被拒 403
        $listRes = $callRoute('/api/v1/ops/operation-logs', '/api/v1/ops/operation-logs', 'list_only');
        /** @var array{code: int, data: array{items: list<array<string, mixed>>}} $listBody */
        $listBody = json_decode((string) $listRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);
        expect($listRes->getStatusCode())->toBe(200)
            ->and(array_key_exists('request_body', $listBody['data']['items'][0]))->toBeFalse()
            ->and(array_key_exists('user_agent', $listBody['data']['items'][0]))->toBeFalse()
            ->and($callRoute('/api/v1/ops/operation-logs/{id:[1-9]\d*}', '/api/v1/ops/operation-logs/1', 'list_only', ['id' => '1'])->getStatusCode())->toBe(403);

        // 持 view 权限可看详情；不存在返回 404；分页越界返回 422
        $detailRes = $callRoute('/api/v1/ops/operation-logs/{id:[1-9]\d*}', '/api/v1/ops/operation-logs/1', 'full', ['id' => '1']);
        /** @var array{code: int, data: array<string, mixed>} $detailBody */
        $detailBody = json_decode((string) $detailRes->rawBody(), true, 512, JSON_THROW_ON_ERROR);
        expect($detailRes->getStatusCode())->toBe(200)
            ->and($detailBody['data']['request_body'])->toBe('{"username":"u2","password":"***"}')
            ->and($callRoute('/api/v1/ops/operation-logs/{id:[1-9]\d*}', '/api/v1/ops/operation-logs/999', 'full', ['id' => '999'])->getStatusCode())->toBe(404)
            ->and($callRoute('/api/v1/ops/login-logs', '/api/v1/ops/login-logs?page_size=101', 'full')->getStatusCode())->toBe(422);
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
    }
});

test('backend ops/module.php page menus stay strictly aligned with frontend ops/routes.tsx paths and permissions', function (): void {
    /** @var array{menus: list<array<string, mixed>>} $manifest */
    $manifest = require dirname(__DIR__, 2) . '/app/module/ops/module.php';
    $backendPages = [];
    foreach ($manifest['menus'] as $node) {
        if (($node['type'] ?? null) === ModuleRegistry::MENU_TYPE_MENU) {
            $backendPages[(string) $node['route_path']] = (string) $node['permission_code'];
        }
    }

    $frontendRoutesSource = file_get_contents(dirname(__DIR__, 3) . '/frontend/src/modules/ops/routes.tsx');
    expect($frontendRoutesSource)->toBeString();
    preg_match_all('/path:\s*\'(\/ops\/[^\']+)\',\s*permission:\s*\'([^\']+)\'/m', (string) $frontendRoutesSource, $matches, PREG_SET_ORDER);
    $frontendPages = [];
    foreach ($matches as $m) {
        $frontendPages[$m[1]] = $m[2];
    }

    expect($backendPages)->toHaveCount(3)
        ->and($frontendPages)->toBe($backendPages);
});
