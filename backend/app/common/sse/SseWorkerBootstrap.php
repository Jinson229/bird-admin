<?php

declare(strict_types=1);

namespace app\common\sse;

use app\common\auth\SessionRevalidatorInterface;
use support\Container;
use support\Log;
use Throwable;
use Webman\Bootstrap;
use Workerman\Timer;
use Workerman\Worker;

/**
 * Webman HTTP Worker 启动期 SSE 引导类（注册于 config/bootstrap.php）：
 * - 仅在真实 HTTP Worker 进程启动时执行，CLI 命令、Pest 测试与文件监控进程安全跳过；
 * - 为当前 Worker 建立 1 条 WorkermanRedisSubscriber 异步订阅连接并复用其原生自动重连/自动重订；
 * - 注册 Worker 级心跳、周期只读会话复核与公开频道探活 Timer。
 */
final class SseWorkerBootstrap implements Bootstrap
{
    private const int MAX_STARTUP_ATTEMPTS = 10;

    private const float STARTUP_RETRY_DELAY_SECONDS = 3.0;

    private static ?SseWorkerRuntime $runtime = null;

    public static function start(?Worker $worker): void
    {
        // CLI 命令、测试进程或非 HTTP 监控进程无需建立 SSE 订阅连接
        if ($worker === null || $worker->name === 'monitor') {
            return;
        }

        $sseConfig = SseConfig::fromEnv();
        $channel = SseConfig::activeChannel();
        $redisConfig = self::resolveRedisConfig();

        $hub = Container::get(SseConnectionHub::class);
        $notifier = Container::get(SseNotifier::class);
        $revalidator = self::resolveRevalidator();
        $subscriber = new WorkermanRedisSubscriber(
            $redisConfig['host'],
            $redisConfig['port'],
            $redisConfig['password'],
        );

        $workerTag = sprintf('%s-%d-%d', $worker->name, $worker->id, getmypid() ?: 0);
        $runtime = new SseWorkerRuntime(
            $hub,
            $subscriber,
            $notifier,
            $revalidator,
            $channel,
            $workerTag,
        );
        self::$runtime = $runtime;

        self::bootSubscriptionWithLimitedStartupRetry($runtime, 1);

        Timer::add($sseConfig['heartbeat_interval'], static function () use ($hub): void {
            $hub->sendHeartbeats();
        });

        Timer::add($sseConfig['session_revalidate_interval'], static function () use ($runtime): void {
            $runtime->runRevalidation();
        });

        Timer::add($sseConfig['pubsub_probe_interval'], static function () use ($runtime): void {
            $runtime->runProbeTick();
        });
    }

    public static function currentRuntime(): ?SseWorkerRuntime
    {
        return self::$runtime;
    }

    /**
     * 仅在进程首次启动 Redis 尚未就绪导致初次构造/订阅抛异常时做有限引导重试；
     * 一旦初次 subscribe() 成功，后续断线重连与重新 SUBSCRIBE 完全交由 workerman/redis 原生托管。
     */
    private static function bootSubscriptionWithLimitedStartupRetry(SseWorkerRuntime $runtime, int $attempt): void
    {
        try {
            $runtime->startSubscription();
        } catch (Throwable $e) {
            Log::error('SSE worker initial Redis subscription failed', [
                'attempt' => $attempt,
                'max_attempts' => self::MAX_STARTUP_ATTEMPTS,
                'exception' => $e::class,
                'message' => $e->getMessage(),
            ]);

            if ($attempt >= self::MAX_STARTUP_ATTEMPTS) {
                return;
            }

            Timer::add(self::STARTUP_RETRY_DELAY_SECONDS, static function () use ($runtime, $attempt): void {
                self::bootSubscriptionWithLimitedStartupRetry($runtime, $attempt + 1);
            }, [], false);
        }
    }

    /**
     * @return array{host: string, port: int, password: string}
     */
    private static function resolveRedisConfig(): array
    {
        $configured = config('redis.default');
        if (is_array($configured)) {
            return [
                'host' => is_string($configured['host'] ?? null) && $configured['host'] !== ''
                    ? $configured['host']
                    : '127.0.0.1',
                'port' => is_int($configured['port'] ?? null) ? $configured['port'] : 6379,
                'password' => is_string($configured['password'] ?? null) ? $configured['password'] : '',
            ];
        }

        return [
            'host' => '127.0.0.1',
            'port' => 6379,
            'password' => '',
        ];
    }

    private static function resolveRevalidator(): ?SessionRevalidatorInterface
    {
        if (!Container::has(SessionRevalidatorInterface::class)) {
            return null;
        }

        $resolved = Container::get(SessionRevalidatorInterface::class);

        return $resolved instanceof SessionRevalidatorInterface ? $resolved : null;
    }
}
