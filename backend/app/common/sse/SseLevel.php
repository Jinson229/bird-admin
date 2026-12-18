<?php

declare(strict_types=1);

namespace app\common\sse;

/**
 * SSE 通知正交展示级别枚举（与 category/topic 业务归类解耦）：
 * - info / success：延迟自动消失（带倒计时进度条与悬停暂停）；
 * - progress：异步长任务常驻进度条，支持按稳定 id 原地刷新并切换终态；
 * - warning：预警类，不自动消失需手动关闭；
 * - alert：警报类，最高权重置顶、高对比醒目样式且需显式确认关闭。
 */
enum SseLevel: string
{
    case INFO = 'info';
    case SUCCESS = 'success';
    case PROGRESS = 'progress';
    case WARNING = 'warning';
    case ALERT = 'alert';

    public function isAutoDismiss(): bool
    {
        return $this === self::INFO || $this === self::SUCCESS;
    }
}
