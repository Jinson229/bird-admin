<?php

declare(strict_types=1);

namespace app\common\sse;

use Workerman\Connection\TcpConnection;

/**
 * Workerman TcpConnection 的极薄 SSE 连接适配器：
 * 保留既有 onClose / onBufferFull 回调链，并直通 TcpConnection::close() 与 destroy()。
 */
final class WorkermanSseConnection implements SseConnectionInterface
{
    private TcpConnection $connection;

    private string $connectionId;

    public function __construct(TcpConnection $connection)
    {
        $this->connection = $connection;
        $this->connectionId = sprintf('wm-%d-%d', $connection->id, spl_object_id($connection));
    }

    public function id(): string
    {
        return $this->connectionId;
    }

    public function send(string $payload): bool
    {
        return $this->connection->send($payload) !== false;
    }

    public function close(?string $finalPayload = null): void
    {
        $this->connection->close($finalPayload);
    }

    public function destroy(): void
    {
        $this->connection->destroy();
    }

    public function setMaxSendBufferSize(int $bytes): void
    {
        $this->connection->maxSendBufferSize = $bytes;
    }

    public function onBufferFull(callable $callback): void
    {
        $previous = $this->connection->onBufferFull;
        $this->connection->onBufferFull = static function (TcpConnection $conn) use ($previous, $callback): void {
            if (is_callable($previous)) {
                $previous($conn);
            }
            $callback();
        };
    }

    public function onClose(callable $callback): void
    {
        $previous = $this->connection->onClose;
        $this->connection->onClose = static function (TcpConnection $conn) use ($previous, $callback): void {
            if (is_callable($previous)) {
                $previous($conn);
            }
            $callback();
        };
    }
}
