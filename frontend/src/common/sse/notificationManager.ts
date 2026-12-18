import {
  DEFAULT_AUTO_DISMISS_DURATION_MS,
  isAutoDismissLevel,
  SSE_LEVEL_PRIORITY,
  type SseNotificationPayload,
} from './types';

export interface SseNotificationItem {
  readonly id: string;
  readonly payload: SseNotificationPayload;
  readonly updatedSeq: number;
  readonly totalDurationMs: number | null;
  readonly remainingMs: number | null;
}

export interface SseNotificationManagerOptions {
  readonly maxAutoDismissCount?: number;
  readonly tickIntervalMs?: number;
  readonly now?: () => number;
}

interface MutableNotificationEntry {
  id: string;
  payload: SseNotificationPayload;
  updatedSeq: number;
  totalDurationMs: number | null;
  remainingMs: number | null;
  lastTickAt: number | null;
}

/**
 * 显式受控 SSE 通知状态管理器（兼容 React useSyncExternalStore）：
 * - 确定性优先级排序：alert (4) > warning (3) > progress (2) > success/info (1)，同级按最新优先；
 * - 支持按稳定 id 原地刷新（progress 百分比推进 -> 无缝切换 success/warning/alert）；
 * - 自动消失类（info/success）受可视上限（默认 4 条）约束优先淘汰最旧普通消息，绝不挤出 alert/warning/progress；
 * - 统一驱动倒计时剩余毫秒与悬停暂停，确保底部倒计时进度条与真实消失时刻 100% 同步。
 */
export class SseNotificationManager {
  private readonly maxAutoDismissCount: number;
  private readonly tickIntervalMs: number;
  private readonly nowFn: () => number;

  private readonly entries = new Map<string, MutableNotificationEntry>();
  private readonly listeners = new Set<() => void>();

  private seq = 0;
  private paused = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private snapshot: readonly SseNotificationItem[] = [];

  constructor(options: SseNotificationManagerOptions = {}) {
    this.maxAutoDismissCount = Math.max(1, options.maxAutoDismissCount ?? 4);
    this.tickIntervalMs = Math.max(16, options.tickIntervalMs ?? 50);
    this.nowFn = options.now ?? (() => Date.now());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): readonly SseNotificationItem[] => {
    return this.snapshot;
  };

  isPaused(): boolean {
    return this.paused;
  }

  upsert(payload: SseNotificationPayload): void {
    const now = this.nowFn();
    this.seq += 1;

    const autoDismiss = isAutoDismissLevel(payload.level);
    const totalDurationMs = autoDismiss ? (payload.durationMs ?? DEFAULT_AUTO_DISMISS_DURATION_MS) : null;

    this.entries.set(payload.id, {
      id: payload.id,
      payload,
      updatedSeq: this.seq,
      totalDurationMs,
      remainingMs: totalDurationMs,
      lastTickAt: autoDismiss && !this.paused ? now : null,
    });

    if (autoDismiss) {
      this.enforceAutoDismissCap();
    }

    this.syncTicker();
    this.rebuildSnapshotAndNotify();
  }

  dismiss(id: string): void {
    if (!this.entries.delete(id)) {
      return;
    }
    this.syncTicker();
    this.rebuildSnapshotAndNotify();
  }

  clearAll(): void {
    if (this.entries.size === 0 && this.tickTimer === null) {
      return;
    }
    this.entries.clear();
    this.paused = false;
    this.stopTicker();
    this.rebuildSnapshotAndNotify();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) {
      return;
    }

    const now = this.nowFn();
    if (paused) {
      // 暂停前先结算截至当前时刻的已消耗倒计时
      this.advanceTimers(now);
      this.paused = true;
      for (const entry of this.entries.values()) {
        entry.lastTickAt = null;
      }
      this.stopTicker();
      this.rebuildSnapshotAndNotify();
      return;
    }

    this.paused = false;
    for (const entry of this.entries.values()) {
      if (entry.remainingMs !== null) {
        entry.lastTickAt = now;
      }
    }
    this.syncTicker();
    this.rebuildSnapshotAndNotify();
  }

  dispose(): void {
    this.clearAll();
    this.listeners.clear();
  }

  private enforceAutoDismissCap(): void {
    const autoItems: MutableNotificationEntry[] = [];
    for (const entry of this.entries.values()) {
      if (isAutoDismissLevel(entry.payload.level)) {
        autoItems.push(entry);
      }
    }

    if (autoItems.length <= this.maxAutoDismissCount) {
      return;
    }

    // 仅按最旧（updatedSeq 最小）淘汰普通自动消失卡片，绝不触碰 alert/warning/progress
    autoItems.sort((a, b) => a.updatedSeq - b.updatedSeq);
    const excess = autoItems.length - this.maxAutoDismissCount;
    for (let i = 0; i < excess; i += 1) {
      const target = autoItems[i];
      if (target) {
        this.entries.delete(target.id);
      }
    }
  }

  private hasActiveCountdown(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.remainingMs !== null) {
        return true;
      }
    }
    return false;
  }

  private syncTicker(): void {
    if (this.paused || !this.hasActiveCountdown()) {
      this.stopTicker();
      return;
    }

    if (this.tickTimer !== null) {
      return;
    }

    this.tickTimer = setInterval(() => {
      const changed = this.advanceTimers(this.nowFn());
      if (changed) {
        this.syncTicker();
        this.rebuildSnapshotAndNotify();
      }
    }, this.tickIntervalMs);
  }

  private stopTicker(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private advanceTimers(now: number): boolean {
    let changed = false;
    const expiredIds: string[] = [];

    for (const entry of this.entries.values()) {
      if (entry.remainingMs === null) {
        continue;
      }
      if (entry.lastTickAt === null) {
        entry.lastTickAt = now;
        continue;
      }
      const elapsed = Math.max(0, now - entry.lastTickAt);
      entry.lastTickAt = now;
      if (elapsed > 0) {
        entry.remainingMs = Math.max(0, entry.remainingMs - elapsed);
        changed = true;
      }
      if (entry.remainingMs <= 0) {
        expiredIds.push(entry.id);
      }
    }

    for (const id of expiredIds) {
      this.entries.delete(id);
      changed = true;
    }

    return changed;
  }

  private rebuildSnapshotAndNotify(): void {
    const sorted = Array.from(this.entries.values()).sort((a, b) => {
      const prioDiff = SSE_LEVEL_PRIORITY[b.payload.level] - SSE_LEVEL_PRIORITY[a.payload.level];
      if (prioDiff !== 0) {
        return prioDiff;
      }
      return b.updatedSeq - a.updatedSeq;
    });

    this.snapshot = sorted.map((entry) => ({
      id: entry.id,
      payload: entry.payload,
      updatedSeq: entry.updatedSeq,
      totalDurationMs: entry.totalDurationMs,
      remainingMs: entry.remainingMs,
    }));

    for (const listener of this.listeners) {
      listener();
    }
  }
}
