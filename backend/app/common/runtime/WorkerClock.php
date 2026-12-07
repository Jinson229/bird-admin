<?php

declare(strict_types=1);

namespace app\common\runtime;

/**
 * Worker 进程单调启动时钟（仅在 Worker 引导期由 ModuleBootstrap::start() 记录一次，无请求级可变状态）。
 * 供 ServerMonitorService 在首次延迟构造时也能准确计算当前 Worker 进程的真实运行时长。
 */
final class WorkerClock
{
    private static ?int $bootedAtNs = null;

    /**
     * 在 Worker 启动引导期标记进程启动单调纳秒时间（默认幂等仅记录首次；测试可传 force=true 重置）。
     */
    public static function markBooted(?int $atNs = null, bool $force = false): void
    {
        if (self::$bootedAtNs === null || $force) {
            self::$bootedAtNs = $atNs ?? hrtime(true);
        }
    }

    /**
     * 获取当前 Worker 进程启动单调纳秒时间；若未显式引导则记录当前时刻作为进程时钟起点。
     */
    public static function bootedAtNs(): int
    {
        if (self::$bootedAtNs === null) {
            self::$bootedAtNs = hrtime(true);
        }

        return self::$bootedAtNs;
    }

    /**
     * 仅供测试重置引导时钟状态。
     */
    public static function reset(): void
    {
        self::$bootedAtNs = null;
    }
}
