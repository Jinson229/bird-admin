<?php

declare(strict_types=1);

namespace app\common\sse;

use Workerman\Redis\Client;

/**
 * workerman/redis v2.1+ 官方异步客户端极薄适配器：
 * 严格仅调用 Client 公开 API（构造函数、auth、subscribe、close），
 * 完全复用其原生自动重连与自动重新 SUBSCRIBE 机制，绝不外挂重复重连循环或窥探内部私有连接属性。
 */
final class WorkermanRedisSubscriber implements SseSubscriberInterface
{
    private string $host;

    private int $port;

    private string $password;

    private ?Client $client = null;

    public function __construct(string $host, int $port, string $password = '')
    {
        $this->host = $host;
        $this->port = $port;
        $this->password = $password;
    }

    public function subscribe(string $channel, callable $onMessage): void
    {
        $this->close();

        $address = sprintf('redis://%s:%d', $this->host, $this->port);
        $client = new Client($address);
        if ($this->password !== '') {
            // 公开 auth() 方法会由 workerman/redis 记录凭据并在断线重连后自动重新认证
            $client->auth($this->password);
        }

        // 公开 subscribe() 方法会由 workerman/redis 记录订阅集合并在断线重连后自动重新 SUBSCRIBE
        $client->subscribe($channel, static function (string $receivedChannel, string $message) use ($onMessage): void {
            $onMessage($receivedChannel, $message);
        });

        $this->client = $client;
    }

    public function close(): void
    {
        if ($this->client !== null) {
            $this->client->close();
            $this->client = null;
        }
    }
}
