<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\auth\DenyAllAuthenticator;
use app\common\database\BaseTable;
use app\common\exception\Handler;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\middleware\RequestIdMiddleware;
use app\common\sse\SseConnectionHub;
use app\common\sse\SseConnectionInterface;
use app\common\sse\SseController;
use app\common\sse\SseNotifier;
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
use Webman\Config;
use Webman\Context;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;
use Webman\Route;
use Webman\Route\Route as RouteObject;

final class FeatureMockSseConnection implements SseConnectionInterface
{
    private string $id;

    public bool $destroyed = false;

    /** @var list<string> */
    public array $frames = [];

    /** @var list<callable(): void> */
    private array $closeListeners = [];

    public function __construct(string $id)
    {
        $this->id = $id;
    }

    public function id(): string
    {
        return $this->id;
    }

    public function send(string $payload): bool
    {
        $this->frames[] = $payload;

        return true;
    }

    public function close(?string $finalPayload = null): void
    {
        if ($finalPayload !== null) {
            $this->frames[] = $finalPayload;
        }
        $this->destroy();
    }

    public function destroy(): void
    {
        $this->destroyed = true;
        foreach ($this->closeListeners as $cb) {
            $cb();
        }
    }

    public function setMaxSendBufferSize(int $bytes): void {}

    public function onBufferFull(callable $callback): void {}

    public function onClose(callable $callback): void
    {
        $this->closeListeners[] = $callback;
    }
}

/**
 * @param list<MiddlewareInterface> $middlewares
 */
function runSseFeaturePipeline(Request $request, array $middlewares, callable $destination): Response
{
    $handler = new Handler(new Logger('sse-feature'), false);
    $next = $destination;
    for ($i = count($middlewares) - 1; $i >= 0; $i--) {
        $middleware = $middlewares[$i];
        $currentNext = $next;
        $next = static fn(Request $req): Response => $middleware->process($req, $currentNext);
    }

    try {
        /** @var Response $response */
        $response = $next($request);

        return $response;
    } catch (Throwable $e) {
        return $handler->render($request, $e);
    }
}

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('GET /api/v1/sse/notifications is explicitly registered with auth_only=true, rejects 401 unauthenticated, and emits Workerman-exact SSE headers plus connected frame', function (): void {
    $configPath = dirname(__DIR__, 2) . '/config';
    if (Route::getByName('common.sse.notifications') === null) {
        Config::load($configPath, ['route', 'bootstrap']);
        Route::load([$configPath]);
    }

    $sseRoute = Route::getByName('common.sse.notifications');
    expect($sseRoute)->toBeInstanceOf(RouteObject::class);
    expect($sseRoute?->param('auth_only'))->toBeTrue();
    expect($sseRoute?->param('public'))->toBeNull();

    // 1. 未认证请求返回 401 统一 JSON 信封与 X-Request-Id
    $unauthReq = new Request("GET /api/v1/sse/notifications HTTP/1.1\r\nHost: localhost\r\nX-Request-Id: req-sse-401\r\n\r\n");
    $unauthReq->route = $sseRoute;

    $hub = new SseConnectionHub();
    $controller = new SseController($hub);

    $unauthRes = runSseFeaturePipeline(
        $unauthReq,
        [
            new RequestIdMiddleware(),
            new CorsMiddleware(),
            new AuthMiddleware(new DenyAllAuthenticator()),
            new PermissionMiddleware(),
        ],
        static fn(Request $req): Response => $controller->notifications($req),
    );
    expect($unauthRes->getStatusCode())->toBe(401);
    expect($unauthRes->getHeader('X-Request-Id'))->toBe('req-sse-401');

    Context::destroy();

    // 2. 已认证无特定菜单权限码的普通登录用户允许建立 SSE 流并返回精确 text/event-stream 头与 connected 首帧
    $authReq = new Request("GET /api/v1/sse/notifications HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer valid-tok\r\nX-Request-Id: req-sse-200\r\n\r\n");
    $authReq->route = $sseRoute;
    $mockConn = new FeatureMockSseConnection('feat-conn-1');
    $authController = new SseController($hub, null, static fn(): SseConnectionInterface => $mockConn);

    $stubAuthenticator = new class implements AuthenticatorInterface {
        public function authenticate(Request $request): AuthContext
        {
            return new AuthContext(88, [], ['all' => false], false, 'tok-hash-88', 5);
        }
    };

    $authRes = runSseFeaturePipeline(
        $authReq,
        [
            new RequestIdMiddleware(),
            new CorsMiddleware(),
            new AuthMiddleware($stubAuthenticator),
            new PermissionMiddleware(),
        ],
        static fn(Request $req): Response => $authController->notifications($req),
    );

    expect($authRes->getStatusCode())->toBe(200);
    expect($authRes->getHeader('Content-Type'))->toBe('text/event-stream');
    expect($authRes->getHeader('Cache-Control'))->toBe('no-cache, no-transform');
    expect($authRes->getHeader('Connection'))->toBe('keep-alive');
    expect($authRes->getHeader('X-Accel-Buffering'))->toBe('no');
    expect($authRes->getHeader('X-Request-Id'))->toBe('req-sse-200');
    // 校验 Workerman Response::__toString() 不会为 text/event-stream 附加 Content-Length
    expect((string) $authRes)->not->toContain('Content-Length:');

    expect($hub->activeCount())->toBe(1);
    expect($hub->userConnectionCount(88))->toBe(1);
    expect($mockConn->frames)->toHaveCount(1);
    expect($mockConn->frames[0])->toContain("event: connected\n");
    expect($mockConn->frames[0])->toContain('"user_id":"88"');
});

test('all session revocation endpoints preserve HTTP 200 and committed revocation when SSE publishing fails', function (string $operation, bool $publishFails): void {
    if (Route::getByName('system.users.update') === null) {
        $configPath = dirname(__DIR__, 2) . '/config';
        Config::load($configPath, ['route', 'bootstrap']);
        Route::load([$configPath]);
    }

    $db = new InMemoryUserConnection();
    $adminId = $db->seedUser(['username' => 'admin', 'is_super_admin' => 1]);
    $userId = $db->seedUser([
        'username' => 'target',
        'nickname' => 'Target',
        'password_hash' => password_hash('Original#123', PASSWORD_DEFAULT),
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . BaseTable::CONNECTION, $db);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $adminToken = $store->issueToken($adminId, 1, '127.0.0.1', 'Admin');
    $firstToken = $store->issueToken($userId, 1, '127.0.0.1', 'Device 1');
    $secondToken = $store->issueToken($userId, 1, '127.0.0.1', 'Device 2');
    $secondSessionId = RedisSessionStore::deriveSessionId($secondToken['token_hash']);
    $isUserWide = in_array($operation, ['disable', 'reset-password', 'change-password', 'delete', 'kick'], true);
    $revokedHashes = $isUserWide
        ? [$firstToken['token_hash'], $secondToken['token_hash']]
        : [$operation === 'logout' ? $firstToken['token_hash'] : $secondToken['token_hash']];

    $hub = new SseConnectionHub();
    $firstConnection = new FeatureMockSseConnection('target-first');
    $secondConnection = new FeatureMockSseConnection('target-second');
    $adminConnection = new FeatureMockSseConnection('admin');
    $hub->register($firstConnection, $userId, $firstToken['token_hash'], 1);
    $hub->register($secondConnection, $userId, $secondToken['token_hash'], 1);
    $hub->register($adminConnection, $adminId, $adminToken['token_hash'], 1);

    /** @var list<array<string, mixed>> $envelopes */
    $envelopes = [];
    /** @var list<array<string, mixed>> $errors */
    $errors = [];
    $revokedBeforePublish = false;
    $notifier = new SseNotifier(
        publisher: static function (string $channel, string $message) use (&$envelopes, &$revokedBeforePublish, $revokedHashes, $store, $publishFails): void {
            $revokedBeforePublish = true;
            foreach ($revokedHashes as $hash) {
                $revokedBeforePublish = $revokedBeforePublish && $store->getTokenPayload($hash) === null;
            }
            /** @var array<string, mixed> $envelope */
            $envelope = json_decode($message, true, 512, JSON_THROW_ON_ERROR);
            $envelopes[] = $envelope;
            if ($publishFails) {
                throw new RuntimeException('PubSub unavailable');
            }
        },
        channelOverride: 'bird:test:sse',
        errorLogger: static function (string $message, array $context) use (&$errors): void {
            $errors[] = $context;
        },
    );
    $userController = new UserController(new UserService($store, null, $notifier));
    $authController = new AuthController(new AuthService($store, new LoginRateLimiter($redis), null, null, null, $notifier));

    [$method, $path, $routeName, $body] = match ($operation) {
        'disable' => ['PUT', "/api/v1/system/users/{$userId}", 'system.users.update', ['nickname' => 'Target', 'status' => 0]],
        'reset-password' => ['PUT', "/api/v1/system/users/{$userId}/password", 'system.users.reset-password', ['new_password' => 'Updated#456', 'new_password_confirmation' => 'Updated#456']],
        'change-password' => ['PUT', '/api/v1/auth/password', 'system.auth.password', ['current_password' => 'Original#123', 'new_password' => 'Updated#456', 'new_password_confirmation' => 'Updated#456']],
        'delete' => ['DELETE', "/api/v1/system/users/{$userId}", 'system.users.destroy', []],
        'kick' => ['POST', "/api/v1/system/users/{$userId}/kick", 'system.users.kick', []],
        'logout' => ['POST', '/api/v1/auth/logout', 'system.auth.logout', []],
        'revoke-session' => ['DELETE', "/api/v1/auth/sessions/{$secondSessionId}", 'system.auth.sessions.revoke', []],
        'revoke-other-sessions' => ['POST', '/api/v1/auth/sessions/revoke-others', 'system.auth.sessions.revoke-others', []],
    };
    $route = Route::getByName($routeName);
    expect($route)->toBeInstanceOf(RouteObject::class);
    $bearerToken = in_array($operation, ['disable', 'reset-password', 'delete', 'kick'], true)
        ? $adminToken['token']
        : $firstToken['token'];
    $requestId = 'req-sse-' . $operation . ($publishFails ? '-failed' : '-ok');
    $json = json_encode($body, JSON_THROW_ON_ERROR);
    $raw = "{$method} {$path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {$bearerToken}\r\nX-Request-Id: {$requestId}\r\nContent-Type: application/json\r\nContent-Length: " . strlen($json) . "\r\n\r\n" . $json;
    $request = new class ($raw) extends Request {
        public function getRemoteIp(): string
        {
            return '127.0.0.1';
        }
    };
    $request->route = $route;
    $callback = $route?->getCallback();
    if (is_array($callback)) {
        $request->controller = $callback[0];
        $request->action = $callback[1];
    }

    $response = runSseFeaturePipeline(
        $request,
        [new RequestIdMiddleware(), new AuthMiddleware(new RedisTokenAuthenticator($store)), new PermissionMiddleware()],
        static fn(Request $req): Response => match ($operation) {
            'disable' => $userController->update($req, $userId),
            'reset-password' => $userController->resetPassword($req, $userId),
            'change-password' => $authController->changePassword($req),
            'delete' => $userController->destroy($req, $userId),
            'kick' => $userController->kick($req, $userId),
            'logout' => $authController->logout($req),
            'revoke-session' => $authController->revokeSession($req, $secondSessionId),
            'revoke-other-sessions' => $authController->revokeOtherSessions($req),
        },
    );
    $decoded = json_decode((string) $response->rawBody(), true, 512, JSON_THROW_ON_ERROR);
    expect($response->getStatusCode())->toBe(200)
        ->and($response->getHeader('X-Request-Id'))->toBe($requestId)
        ->and($decoded['code'])->toBe(0)
        ->and($revokedBeforePublish)->toBeTrue()
        ->and($envelopes)->toHaveCount(1);
    foreach ($revokedHashes as $hash) {
        expect($store->getTokenPayload($hash))->toBeNull();
    }
    expect($store->getTokenPayload($adminToken['token_hash']))->not->toBeNull();

    $envelope = $envelopes[0];
    $reason = match ($operation) {
        'disable' => 'account_disabled',
        'reset-password' => 'password_reset',
        'change-password' => 'password_changed',
        'delete' => 'account_deleted',
        'kick' => 'kicked',
        'logout' => 'logout',
        default => 'session_revoked',
    };
    expect($envelope['kind'])->toBe('session_revoked')
        ->and($envelope['payload']['reason'])->toBe($reason);
    if ($isUserWide) {
        expect($envelope['target'])->toBe('user')
            ->and($envelope['user_id'])->toBe((string) $userId)
            ->and($envelope['revoked_token_hashes'])->toEqualCanonicalizing($revokedHashes)
            ->and($envelope['account_terminated'])->toBe($operation === 'delete')
            ->and($envelope['min_valid_session_version'])->toBe($operation === 'delete' ? null : 2);
        if ($operation === 'delete') {
            expect($db->rows)->not->toHaveKey($userId);
        } else {
            expect($db->rows[$userId]['session_version'])->toBe(2);
        }
    } else {
        expect($envelope['target'])->toBe('tokens')
            ->and($envelope['token_hashes'])->toBe($revokedHashes)
            ->and($db->rows[$userId]['session_version'])->toBe(1);
        $retainedHash = $operation === 'logout' ? $secondToken['token_hash'] : $firstToken['token_hash'];
        expect($store->getTokenPayload($retainedHash))->not->toBeNull();
    }
    if ($operation === 'disable') {
        expect($db->rows[$userId]['status'])->toBe(0);
    }
    if (in_array($operation, ['reset-password', 'change-password'], true)) {
        expect(password_verify('Updated#456', $db->rows[$userId]['password_hash']))->toBeTrue();
    }
    if ($operation === 'revoke-other-sessions') {
        expect($decoded['data']['revoked_count'])->toBe(1);
    }

    if ($publishFails) {
        expect($errors)->toHaveCount(1)
            ->and($errors[0]['request_id'])->toBe($requestId)
            ->and($errors[0]['kind'])->toBe('session_revoked')
            ->and($errors[0]['message'])->toBe('PubSub unavailable')
            ->and($firstConnection->destroyed)->toBeFalse()
            ->and($secondConnection->destroyed)->toBeFalse();
    } else {
        expect($errors)->toBe([]);
        // 控制信号延迟到达时，已重新登录的 v2 会话仍应保留。
        $newConnection = null;
        if (in_array($operation, ['reset-password', 'change-password', 'kick'], true)) {
            $newToken = $store->issueToken($userId, 2, '127.0.0.1', 'New device');
            $newConnection = new FeatureMockSseConnection('target-new');
            $hub->register($newConnection, $userId, $newToken['token_hash'], 2);
        }
        $hub->dispatchEnvelope($envelope);
        expect($firstConnection->destroyed)->toBe($isUserWide || $operation === 'logout')
            ->and($secondConnection->destroyed)->toBe($isUserWide || $operation !== 'logout');
        foreach ([$firstConnection, $secondConnection] as $connection) {
            if ($connection->destroyed) {
                expect($connection->frames)->toHaveCount(1)
                    ->and($connection->frames[0])->toContain("event: session_revoked\n", '"reason":"' . $reason . '"');
            } else {
                expect($connection->frames)->toBe([]);
            }
        }
        if ($newConnection !== null) {
            expect($newConnection->destroyed)->toBeFalse()
                ->and($newConnection->frames)->toBe([]);
        }
    }
    expect($adminConnection->destroyed)->toBeFalse()
        ->and($adminConnection->frames)->toBe([]);
})->with(['disable', 'reset-password', 'change-password', 'delete', 'kick', 'logout', 'revoke-session', 'revoke-other-sessions'])
    ->with(['publish succeeds' => false, 'publish fails' => true]);
