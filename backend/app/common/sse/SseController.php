<?php

declare(strict_types=1);

namespace app\common\sse;

use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use support\Container;
use Webman\Http\Request;
use Webman\Http\Response;
use Workerman\Connection\TcpConnection;
use Workerman\Protocols\Http\ServerSentEvents;
use Workerman\Timer;
use Workerman\Worker;

/**
 * 认证受保护的 SSE 长连接端点控制器（显式注册于 config/route.php，路由参数 auth_only => true）：
 * - 响应头精确输出 Content-Type: text/event-stream 以命中 Workerman 原生 SSE 直出模式（不追加 Content-Length）；
 * - 经 RequestIdMiddleware 与 CorsMiddleware 自动附加 X-Request-Id 与受控 CORS 响应头；
 * - 将当前连接绑定到认证用户、令牌哈希与签发 sessionVersion，并在响应头刷出后立即下发 connected 确认帧。
 */
final class SseController
{
    private ?SseConnectionHub $hub;

    /** @var callable(callable(): void): void */
    private $afterHeadersFlush;

    /** @var (callable(Request): ?SseConnectionInterface)|null */
    private $connectionResolver;

    private ?SsePendingNotificationStore $pendingStore;

    /**
     * @param (callable(callable(): void): void)|null $afterHeadersFlush
     * @param (callable(Request): ?SseConnectionInterface)|null $connectionResolver
     */
    public function __construct(
        ?SseConnectionHub $hub = null,
        ?callable $afterHeadersFlush = null,
        ?callable $connectionResolver = null,
        ?SsePendingNotificationStore $pendingStore = null,
    ) {
        $this->hub = $hub;
        $this->connectionResolver = $connectionResolver;
        $this->pendingStore = $pendingStore;
        $this->afterHeadersFlush = $afterHeadersFlush ?? static function (callable $callback): void {
            if (class_exists(Timer::class) && class_exists(Worker::class) && Worker::getAllWorkers() !== []) {
                // 在下一事件循环 tick 下发首帧，确保 Workerman 已先刷出 HTTP 200 SSE 响应头
                Timer::add(0.001, $callback, [], false);

                return;
            }
            $callback();
        };
    }

    public function notifications(Request $request): Response
    {
        $auth = AuthContext::current();
        if ($auth === null) {
            throw new AuthException('Authentication required');
        }

        $sseConnection = $this->resolveConnection($request);
        if ($sseConnection !== null) {
            $hub = $this->resolveHub();
            $hub->register(
                $sseConnection,
                $auth->userId(),
                $auth->tokenHash(),
                $auth->sessionVersion(),
            );

            $connId = $sseConnection->id();
            $connectedPayload = json_encode([
                'connection_id' => $connId,
                'user_id' => (string) $auth->userId(),
                'connected_at' => SsePayloadValidator::formatIsoNow(),
            ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

            $connectedFrame = (string) new ServerSentEvents([
                'event' => 'connected',
                'data' => is_string($connectedPayload) ? $connectedPayload : '{}',
            ]);

            $tokenHash = $auth->tokenHash();
            $pendingStore = $this->resolvePendingStore();
            ($this->afterHeadersFlush)(static function () use ($hub, $connId, $connectedFrame, $tokenHash, $pendingStore): void {
                if (!$hub->sendToConnection($connId, $connectedFrame)) {
                    return;
                }
                if ($tokenHash === null || $tokenHash === '') {
                    return;
                }
                foreach ($pendingStore->consumeForToken($tokenHash) as $payload) {
                    $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                    if (!is_string($json)) {
                        continue;
                    }
                    $frameData = [
                        'event' => 'notification',
                        'data' => $json,
                    ];
                    if ($payload['id'] !== '' && preg_match('/[\x00-\x1F\x7F]/', $payload['id']) !== 1) {
                        $frameData['id'] = $payload['id'];
                    }
                    $frame = (string) new ServerSentEvents($frameData);
                    if (!$hub->sendToConnection($connId, $frame)) {
                        break;
                    }
                }
            });
        }

        // Workerman Response::__toString() 仅在 Content-Type 精确等于 'text/event-stream' 时直出头块并保活长连接
        return new Response(200, [
            'Content-Type' => 'text/event-stream',
            'Cache-Control' => 'no-cache, no-transform',
            'Connection' => 'keep-alive',
            'X-Accel-Buffering' => 'no',
        ]);
    }

    private function resolveConnection(Request $request): ?SseConnectionInterface
    {
        if ($this->connectionResolver !== null) {
            return ($this->connectionResolver)($request);
        }

        $raw = $request->connection;
        if ($raw instanceof TcpConnection) {
            return new WorkermanSseConnection($raw);
        }

        return null;
    }

    private function resolveHub(): SseConnectionHub
    {
        if ($this->hub !== null) {
            return $this->hub;
        }

        /** @var SseConnectionHub $resolved */
        $resolved = Container::get(SseConnectionHub::class);

        return $resolved;
    }

    private function resolvePendingStore(): SsePendingNotificationStore
    {
        if ($this->pendingStore !== null) {
            return $this->pendingStore;
        }

        /** @var SsePendingNotificationStore $resolved */
        $resolved = Container::get(SsePendingNotificationStore::class);

        return $resolved;
    }
}
