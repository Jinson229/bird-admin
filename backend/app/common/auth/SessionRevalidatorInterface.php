<?php

declare(strict_types=1);

namespace app\common\auth;

use app\common\exception\ServiceUnavailableException;

/**
 * 长连接只读会话有效性复核契约（由具体认证模块实现并在 config/dependence.php 绑定）。
 * 供 SSE 推送基座在周期复核与 Pub/Sub 订阅恢复后校验存量连接，严禁在复核中延长令牌滑动过期时间。
 */
interface SessionRevalidatorInterface
{
    /**
     * 只读核验指定用户与令牌哈希对应的会话是否仍有效（令牌未过期、账号启用且 session_version 匹配）：
     * - 返回 true 表示有效（不刷新令牌 TTL）；
     * - 返回 false 表示令牌已过期、已吊销、账号已禁用/删除或版本已失效；
     * - 底层会话存储（Redis/数据库）不可用时 MUST 抛出 ServiceUnavailableException 供调用方 fail-closed 处置。
     *
     * @throws ServiceUnavailableException
     */
    public function isSessionActive(
        int|string $userId,
        string $tokenHash,
        ?int $expectedSessionVersion = null,
    ): bool;
}
