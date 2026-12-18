<?php

declare(strict_types=1);

namespace app\common\sse;

/**
 * 跨进程 Redis Pub/Sub 异步订阅薄接口，隔离 Workerman\Redis\Client 以便单测替换。
 */
interface SseSubscriberInterface
{
    /**
     * 订阅指定频道，收到消息时回调 $onMessage($channel, $message)。
     *
     * @param callable(string, string): void $onMessage
     */
    public function subscribe(string $channel, callable $onMessage): void;

    public function close(): void;
}
