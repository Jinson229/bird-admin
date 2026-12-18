<?php

declare(strict_types=1);

namespace app\common\sse;

/**
 * SSE 底层连接薄抽象，显式区分优雅关闭 close() 与立即释放 Socket FD 的 destroy()，
 * 便于 SseConnectionHub 在常驻 Worker 与 Pest 单元测试中一致治理缓冲满与关闭超时。
 */
interface SseConnectionInterface
{
    public function id(): string;

    /**
     * 写入原始 SSE 帧文本；返回 false 表示底层发送缓冲已满或连接已关闭。
     */
    public function send(string $payload): bool;

    /**
     * 优雅关闭连接（可携带最后一帧，例如 session_revoked）；若发送缓冲非空可能暂处 CLOSING 态。
     */
    public function close(?string $finalPayload = null): void;

    /**
     * 立即强制销毁底层 Socket 释放 FD，不等待发送缓冲排空。
     */
    public function destroy(): void;

    /**
     * 设置单连接发送缓冲区字节上限，防慢客户端无限堆积内存。
     */
    public function setMaxSendBufferSize(int $bytes): void;

    /**
     * @param callable(): void $callback
     */
    public function onBufferFull(callable $callback): void;

    /**
     * @param callable(): void $callback
     */
    public function onClose(callable $callback): void;
}
