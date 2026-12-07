<?php

declare(strict_types=1);

use app\common\audit\AuditLog;
use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\event\EventBus;
use app\common\event\HttpOperationCompletedEvent;
use app\common\exception\ConflictException;
use app\common\exception\Handler;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\common\http\JsonResponder;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\OperationAuditMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\module\ModuleRegistry;
use Monolog\Logger;
use Webman\App;
use Webman\Config;
use Webman\Context;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\Middleware;
use Webman\Route\Route as RouteObject;

final class AuditRealChainTestController
{
    #[AuditLog('创建演示资源', redactFields: ['otp_code'])]
    public function create(Request $request): Response
    {
        return JsonResponder::success(['created' => true]);
    }

    #[AuditLog('修改密码演示', recordQuery: false, recordBody: false)]
    public function secretAction(Request $request): Response
    {
        return JsonResponder::success(null, 'Updated');
    }

    #[AuditLog('跳过审计动作', enabled: false)]
    public function skipped(Request $request): Response
    {
        return JsonResponder::success(['skipped' => true]);
    }

    #[AuditLog('导出演示报表')]
    public function exportGet(Request $request): Response
    {
        return JsonResponder::success(['rows' => 10]);
    }

    public function unannotatedPost(Request $request): Response
    {
        return JsonResponder::success(['fallback' => true]);
    }

    public function unannotatedGet(Request $request): Response
    {
        return JsonResponder::success(['ok' => true]);
    }

    #[AuditLog('触发422校验')]
    public function trigger422(Request $request): Response
    {
        throw new ValidationException('Field invalid', ['name' => ['Invalid name']]);
    }

    #[AuditLog('触发404不存在')]
    public function trigger404(Request $request): Response
    {
        throw new NotFoundException('Target missing');
    }

    #[AuditLog('触发409冲突')]
    public function trigger409(Request $request): Response
    {
        throw new ConflictException('Duplicate record');
    }

    #[AuditLog('触发500数据库错误')]
    public function trigger500(Request $request): Response
    {
        throw new RuntimeException('SQLSTATE[42S02]: Table secret_table does not exist');
    }

    #[AuditLog('触发405方法不允许')]
    public function trigger405(Request $request): Response
    {
        $res = new Response(405, ['Content-Type' => 'application/json'], '{"code":40500,"msg":"Method not allowed","data":null}');
        $res->exception(new RuntimeException('Method not allowed'));

        return $res;
    }
}

final class AuditTestEventCollector
{
    /** @var list<HttpOperationCompletedEvent> */
    public static array $events = [];

    public static bool $shouldThrow = false;

    public function handle(HttpOperationCompletedEvent $event): void
    {
        if (self::$shouldThrow) {
            throw new RuntimeException('SQLSTATE[HY000]: INSERT ops_operation_log secret=SYNTH_MW_SECRET_7788');
        }
        self::$events[] = $event;
    }
}

/**
 * 构造测试用 Request（支持非法 UTF-8 原始 query string 与超长 User-Agent）。
 *
 * @param array<string, string> $headers
 */
function makeAuditRawRequest(
    string $method,
    string $uri,
    ?string $rawBody = null,
    array $headers = [],
): Request {
    $bodyStr = $rawBody ?? '';
    $raw = "{$method} {$uri} HTTP/1.1\r\nHost: localhost\r\n";
    if ($bodyStr !== '') {
        $headers['Content-Type'] ??= 'application/json';
        $headers['Content-Length'] = (string) strlen($bodyStr);
    }
    foreach ($headers as $k => $v) {
        $raw .= "{$k}: {$v}\r\n";
    }
    $raw .= "\r\n" . $bodyStr;

    return new Request($raw);
}

test('OperationAuditMiddleware captures 200/403/404/409/422/500 through real Webman App::getCallback() and Response::exception(), enforces redaction, valid <=8KB JSON truncation, and total non-blocking isolation', function (): void {
    Context::destroy();
    AuditTestEventCollector::$events = [];
    AuditTestEventCollector::$shouldThrow = false;

    $registry = new ModuleRegistry();
    $bus = new EventBus();
    $bus->boot([
        HttpOperationCompletedEvent::class => [
            [AuditTestEventCollector::class, 'handle'],
        ],
    ]);

    $capturedAuditErrors = [];
    $loggerThrows = false;
    $auditMiddleware = new OperationAuditMiddleware(
        $registry,
        $bus,
        static function (string $msg, array $ctx) use (&$capturedAuditErrors, &$loggerThrows): void {
            $capturedAuditErrors[] = $ctx;
            if ($loggerThrows) {
                throw new RuntimeException('Monolog disk full');
            }
        }
    );

    $stubAuth = new class implements AuthenticatorInterface {
        public function authenticate(Request $request): AuthContext
        {
            $role = (string) ($request->header('X-Test-Role') ?? 'admin');
            if ($role === 'limited') {
                return new AuthContext(20, ['demo:item:list'], [], false);
            }

            return new AuthContext(10, ['demo:item:create', 'demo:item:export'], [], false);
        }
    };

    // 通过真实 Webman App::getCallback() 组装中间件链与异常转换（与线上 Worker 行为完全一致）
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

    // 初始化真实全局异常处理器（debug=false）与自定义中间件实例
    $customContainer = new class ($auditMiddleware, $stubAuth) extends \Webman\Container {
        private OperationAuditMiddleware $auditMw;

        private AuthenticatorInterface $auth;

        public function __construct(OperationAuditMiddleware $auditMw, AuthenticatorInterface $auth)
        {
            $this->auditMw = $auditMw;
            $this->auth = $auth;
        }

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
            if ($name === Handler::class) {
                return new Handler(new Logger('test'), false);
            }

            return parent::make($name, $constructor);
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

        $invokeRealWebman = static function (string $method, string $uri, string $actionMethod, ?string $perm, ?string $body = null, array $headers = []) use (&$invokeRealWebman): Response {
            Context::destroy();
            $path = explode('?', $uri, 2)[0];
            $route = (new RouteObject([$method], $path, [AuditRealChainTestController::class, $actionMethod]))
                ->name('demo.' . $actionMethod);
            if ($perm !== null) {
                $route->setParams(['permission' => $perm]);
            } else {
                $route->setParams(['auth_only' => true]);
            }

            $callback = App::getCallback('', '', [AuditRealChainTestController::class, $actionMethod], [], true, $route);
            $request = makeAuditRawRequest($method, $uri, $body, $headers);
            $request->controller = AuditRealChainTestController::class;
            $request->action = $actionMethod;
            $request->route = $route;

            /** @var Response $res */
            $res = $callback($request);

            return $res;
        };

        // 1. 正常 200 + 敏感字段（password/email/phone/otp_code）脱敏 + 超长 User-Agent 截断 <= 512 字节
        $longUa = str_repeat('中A', 300); // 1200 字节多字节字符
        $res200 = $invokeRealWebman(
            'POST',
            '/api/v1/demo/items?token=secret-q&page=1',
            'create',
            'demo:item:create',
            json_encode([
                'name' => 'demo',
                'password' => 'MySecret123',
                'email' => 'alice@example.com',
                'phone' => '13800138000',
                'nested' => ['otp_code' => '654321', 'safe' => 'ok'],
            ], JSON_THROW_ON_ERROR),
            ['User-Agent' => $longUa]
        );
        expect($res200->getStatusCode())->toBe(200)
            ->and(AuditTestEventCollector::$events)->toHaveCount(1);

        $ev1 = AuditTestEventCollector::$events[0];
        expect($ev1->actionLabel())->toBe('创建演示资源')
            ->and($ev1->httpStatus())->toBe(200)
            ->and($ev1->responseCode())->toBe(0)
            ->and($ev1->userId())->toBe(10)
            ->and(strlen($ev1->userAgent()))->toBeLessThanOrEqual(512)
            ->and(mb_check_encoding($ev1->userAgent(), 'UTF-8'))->toBeTrue();

        /** @var array<string, mixed> $decodedQuery */
        $decodedQuery = json_decode((string) $ev1->requestQuery(), true, 512, JSON_THROW_ON_ERROR);
        /** @var array<string, mixed> $decodedBody */
        $decodedBody = json_decode((string) $ev1->requestBody(), true, 512, JSON_THROW_ON_ERROR);
        expect($decodedQuery)->toBe(['token' => '***', 'page' => '1'])
            ->and($decodedBody)->toBe([
                'name' => 'demo',
                'password' => '***',
                'email' => '***',
                'phone' => '***',
                'nested' => ['otp_code' => '***', 'safe' => 'ok'],
            ]);

        // 2. 真实 App::getCallback() 链路下的 403 / 422 / 404 / 405 / 409 / 500 全部经 Response::exception() 精准记录
        $res403 = $invokeRealWebman('POST', '/api/v1/demo/items', 'create', 'demo:item:create', '{"name":"x"}', ['X-Test-Role' => 'limited']);
        $res422 = $invokeRealWebman('POST', '/api/v1/demo/422', 'trigger422', null, '{"name":""}');
        $res404 = $invokeRealWebman('DELETE', '/api/v1/demo/404', 'trigger404', null);
        $res405 = $invokeRealWebman('PUT', '/api/v1/demo/405', 'trigger405', null);
        $res409 = $invokeRealWebman('PUT', '/api/v1/demo/409', 'trigger409', null, '{}');
        $res500 = $invokeRealWebman('POST', '/api/v1/demo/500', 'trigger500', null, '{}');

        expect($res403->getStatusCode())->toBe(403)
            ->and($res422->getStatusCode())->toBe(422)
            ->and($res404->getStatusCode())->toBe(404)
            ->and($res405->getStatusCode())->toBe(405)
            ->and($res409->getStatusCode())->toBe(409)
            ->and($res500->getStatusCode())->toBe(500)
            ->and(AuditTestEventCollector::$events)->toHaveCount(7);

        expect(AuditTestEventCollector::$events[1]->httpStatus())->toBe(403)
            ->and(AuditTestEventCollector::$events[2]->httpStatus())->toBe(422)
            ->and(AuditTestEventCollector::$events[2]->errorMessage())->toBe('Field invalid')
            ->and(AuditTestEventCollector::$events[3]->httpStatus())->toBe(404)
            ->and(AuditTestEventCollector::$events[4]->httpStatus())->toBe(405)
            ->and(AuditTestEventCollector::$events[4]->errorMessage())->toBe('Method not allowed')
            ->and(AuditTestEventCollector::$events[5]->httpStatus())->toBe(409)
            ->and(AuditTestEventCollector::$events[6]->httpStatus())->toBe(500)
            // 500 未预期异常强制脱敏为通用文本，严禁落盘 SQLSTATE 细节
            ->and(AuditTestEventCollector::$events[6]->errorMessage())->toBe('Internal Server Error');

        // 3. recordQuery:false / recordBody:false、enabled:false 豁免、GET 显式注解开启、未注解 POST 兜底与未注解 GET 跳过
        $invokeRealWebman('PUT', '/api/v1/demo/secret?k=v', 'secretAction', null, '{"old":"1","new":"2"}');
        $evSecret = end(AuditTestEventCollector::$events);
        expect($evSecret)->toBeInstanceOf(HttpOperationCompletedEvent::class)
            ->and($evSecret->requestQuery())->toBeNull()
            ->and($evSecret->requestBody())->toBeNull();

        $countBeforeSkip = count(AuditTestEventCollector::$events);
        $invokeRealWebman('POST', '/api/v1/demo/skip', 'skipped', null, '{}');
        $invokeRealWebman('GET', '/api/v1/demo/plain-get', 'unannotatedGet', null);
        expect(AuditTestEventCollector::$events)->toHaveCount($countBeforeSkip);

        $invokeRealWebman('GET', '/api/v1/demo/export?type=csv', 'exportGet', 'demo:item:export');
        $invokeRealWebman('POST', '/api/v1/demo/unannotated-post', 'unannotatedPost', null, '{"a":1}');
        expect(AuditTestEventCollector::$events)->toHaveCount($countBeforeSkip + 2)
            ->and(AuditTestEventCollector::$events[$countBeforeSkip]->actionLabel())->toBe('导出演示报表')
            ->and(AuditTestEventCollector::$events[$countBeforeSkip + 1]->actionLabel())->toBe('demo.unannotatedPost');

        // 4. 非法 UTF-8 查询参数 ?q=%FF 与审计监听器+日志器双抛异常均绝不影响原 200 响应
        $resInvalidUtf8 = $invokeRealWebman('POST', '/api/v1/demo/items?q=%FF', 'create', 'demo:item:create', '{"name":"utf8-safe"}');
        expect($resInvalidUtf8->getStatusCode())->toBe(200);
        $evUtf8 = end(AuditTestEventCollector::$events);
        expect($evUtf8)->toBeInstanceOf(HttpOperationCompletedEvent::class)
            ->and(json_decode((string) $evUtf8->requestQuery(), true))->toBeArray();

        AuditTestEventCollector::$shouldThrow = true;
        $loggerThrows = true;
        $resStill200 = $invokeRealWebman('POST', '/api/v1/demo/items', 'create', 'demo:item:create', '{"name":"safe","password":"top-secret"}');
        expect($resStill200->getStatusCode())->toBe(200)
            ->and($capturedAuditErrors)->toHaveCount(1)
            // 失败日志仅含白名单安全字段与固定 error_category，严禁泄露原始异常消息、SQL 或密码
            ->and(array_keys($capturedAuditErrors[0]))->toBe([
                'event', 'request_id', 'user_id', 'method', 'path', 'route_name', 'exception_class', 'error_category',
            ])
            ->and(json_encode($capturedAuditErrors[0], JSON_THROW_ON_ERROR))->not->toContain('SYNTH_MW_SECRET_7788')
            ->and(json_encode($capturedAuditErrors[0], JSON_THROW_ON_ERROR))->not->toContain('SQLSTATE');

        // 5. > 8192 字节超大载荷截断后严格 <= 8192 字节且恒为合法可解析 JSON（含 _truncated 标记）
        $hugePayload = [];
        for ($i = 0; $i < 40; $i++) {
            $hugePayload['field_' . $i] = str_repeat('汉', 400);
        }
        $encodedHuge = OperationAuditMiddleware::encodeRedactedPayload($hugePayload);
        expect($encodedHuge)->toBeString()
            ->and(strlen((string) $encodedHuge))->toBeLessThanOrEqual(OperationAuditMiddleware::MAX_PAYLOAD_BYTES);
        /** @var array<string, mixed> $parsedHuge */
        $parsedHuge = json_decode((string) $encodedHuge, true, 512, JSON_THROW_ON_ERROR);
        expect($parsedHuge['_truncated'])->toBeTrue()
            ->and($parsedHuge['original_bytes'])->toBeGreaterThan(OperationAuditMiddleware::MAX_PAYLOAD_BYTES);

        // 6. 未匹配路由（$request->route === null）安全跳过不抛错
        Context::destroy();
        AuthContext::bind(new AuthContext(10, [], [], false));
        $unmatchedReq = makeAuditRawRequest('POST', '/api/v1/unknown', '{}');
        $unmatchedRes = $auditMiddleware->process($unmatchedReq, static fn(): Response => new Response(404));
        expect($unmatchedRes->getStatusCode())->toBe(404);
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
        AuditTestEventCollector::$shouldThrow = false;
        Context::destroy();
    }
});
