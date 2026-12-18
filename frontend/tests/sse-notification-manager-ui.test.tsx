import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SseNotificationManager } from '@/common/sse/notificationManager';
import { SseNotificationViewport } from '@/common/sse/SseNotificationViewport';
import type { SseNotificationPayload } from '@/common/sse/types';
import { formatDateTime, formatTimeShort } from '@/common/utils/dateTime';

const ORIGINAL_INNER_HEIGHT = window.innerHeight;

function setWindowInnerHeight(height: number): void {
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  });
  window.dispatchEvent(new Event('resize'));
}

function makePayload(
  overrides: Partial<SseNotificationPayload> & Pick<SseNotificationPayload, 'id' | 'level' | 'title'>
): SseNotificationPayload {
  const isAuto = overrides.level === 'info' || overrides.level === 'success';
  return {
    content: `${overrides.title} 内容`,
    createdAt: '2026-12-15T20:58:12+08:00',
    category: null,
    topic: null,
    durationMs: isAuto ? 5000 : null,
    progress: overrides.level === 'progress' ? 20 : null,
    action: null,
    ...overrides,
  };
}

describe('SseNotificationManager and SseNotificationViewport', () => {
  beforeEach(() => {
    setWindowInnerHeight(900);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setWindowInnerHeight(ORIGINAL_INNER_HEIGHT);
  });

  it('orders alert > warning > progress > success/info, protects high-priority items from auto-dismiss cap, and updates progress in place', () => {
    const manager = new SseNotificationManager({ maxAutoDismissCount: 3 });

    manager.upsert(makePayload({ id: 'info-1', level: 'info', title: '普通 1' }));
    manager.upsert(makePayload({ id: 'warn-1', level: 'warning', title: '预警 1' }));
    manager.upsert(makePayload({ id: 'prog-1', level: 'progress', title: '导出任务', progress: 25 }));
    manager.upsert(makePayload({ id: 'alert-1', level: 'alert', title: '严重警报' }));

    // 突发涌入 4 条 info（超过上限 3），仅淘汰最旧的 info-1，绝不挤出 alert/warning/progress
    manager.upsert(makePayload({ id: 'info-2', level: 'info', title: '普通 2' }));
    manager.upsert(makePayload({ id: 'info-3', level: 'info', title: '普通 3' }));
    manager.upsert(makePayload({ id: 'info-4', level: 'info', title: '普通 4' }));

    const ids = manager.getSnapshot().map((i) => i.id);
    expect(ids[0]).toBe('alert-1');
    expect(ids[1]).toBe('warn-1');
    expect(ids[2]).toBe('prog-1');
    expect(ids).not.toContain('info-1');
    expect(ids).toEqual(['alert-1', 'warn-1', 'prog-1', 'info-4', 'info-3', 'info-2']);

    // 长任务同 id 原地刷新进度并无缝切换为 success 终态
    manager.upsert(makePayload({ id: 'prog-1', level: 'progress', title: '导出任务', progress: 80 }));
    expect(manager.getSnapshot().find((i) => i.id === 'prog-1')?.payload.progress).toBe(80);
    expect(manager.getSnapshot().filter((i) => i.id === 'prog-1')).toHaveLength(1);

    manager.upsert(makePayload({ id: 'prog-1', level: 'success', title: '导出完成', durationMs: 4000 }));
    const transitioned = manager.getSnapshot().find((i) => i.id === 'prog-1');
    expect(transitioned?.payload.level).toBe('success');
    expect(transitioned?.totalDurationMs).toBe(4000);

    manager.dispose();
  });

  it('renders 24-hour HH:mm message time with full datetime tooltip and degrades safely on invalid createdAt', () => {
    const manager = new SseNotificationManager();
    render(<SseNotificationViewport manager={manager} onNavigate={vi.fn()} />);

    const validCreatedAt = '2026-12-15T20:58:12+08:00';
    act(() => {
      manager.upsert(
        makePayload({
          id: 'time-valid',
          level: 'warning',
          title: '带时间消息',
          createdAt: validCreatedAt,
        })
      );
      manager.upsert(
        makePayload({
          id: 'time-invalid',
          level: 'info',
          title: '非法时间消息',
          createdAt: 'invalid-timestamp',
        })
      );
    });

    const validCard = document.querySelector('[data-sse-id="time-valid"]');
    const timeEl = validCard?.querySelector('time[data-sse-time]');
    expect(timeEl).not.toBeNull();
    expect(timeEl?.textContent).toBe(formatTimeShort(validCreatedAt));
    expect(timeEl?.textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(timeEl?.getAttribute('dateTime')).toBe(validCreatedAt);
    expect(timeEl?.getAttribute('title')).toBe(formatDateTime(validCreatedAt));

    const invalidCard = document.querySelector('[data-sse-id="time-invalid"]');
    expect(invalidCard?.querySelector('time[data-sse-time]')).toBeNull();

    act(() => {
      manager.dispose();
    });
  });

  it('never collapses auto-dismiss info/success notifications while still pausing their countdowns on hover', () => {
    vi.useFakeTimers();
    let now = 500_000;
    const manager = new SseNotificationManager({ maxAutoDismissCount: 4, tickIntervalMs: 50, now: () => now });
    render(<SseNotificationViewport manager={manager} onNavigate={vi.fn()} />);

    // 即使同时存在 4 条自动消失通知（> 3）且窗口较矮，也绝不折叠，全部保持可见
    act(() => {
      setWindowInnerHeight(260);
      manager.upsert(makePayload({ id: 'auto-1', level: 'success', title: '登录成功', durationMs: 2000 }));
      manager.upsert(makePayload({ id: 'auto-2', level: 'info', title: 'SPI 回调 1', durationMs: 2000 }));
      manager.upsert(makePayload({ id: 'auto-3', level: 'info', title: 'SPI 回调 2', durationMs: 2000 }));
      manager.upsert(makePayload({ id: 'auto-4', level: 'info', title: 'SPI 回调 3', durationMs: 2000 }));
    });

    const viewport = document.querySelector('[data-sse-viewport]')!;
    expect(viewport.getAttribute('data-sse-auto-collapse')).toBe('false');
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('false');
    expect(viewport.getAttribute('data-sse-auto-dismiss-count')).toBe('4');
    expect(document.querySelector('[data-sse-collapse-hint]')).toBeNull();
    expect(document.querySelectorAll('[data-sse-card-wrapper][data-sse-card-visible="true"]')).toHaveLength(4);

    // 鼠标移入期间倒计时暂停，移出后恢复并在到期时自动消失
    fireEvent.mouseEnter(viewport);
    act(() => {
      now += 4000;
      vi.advanceTimersByTime(4000);
    });
    expect(manager.getSnapshot()).toHaveLength(4);

    fireEvent.mouseLeave(viewport);
    act(() => {
      now += 2100;
      vi.advanceTimersByTime(2100);
    });
    expect(manager.getSnapshot()).toHaveLength(0);

    act(() => {
      manager.dispose();
    });
  });

  it('auto-collapses persistent cards only when count exceeds threshold or total height exceeds window height', () => {
    const manager = new SseNotificationManager({ maxAutoDismissCount: 4 });
    render(<SseNotificationViewport manager={manager} onNavigate={vi.fn()} />);

    // 1. 窗口高度充足（900px）时，2 条与 3 条常驻卡片均保持自然展开
    act(() => {
      manager.upsert(makePayload({ id: 'w-1', level: 'warning', title: '预警 1' }));
      manager.upsert(makePayload({ id: 'w-2', level: 'warning', title: '预警 2' }));
    });
    const viewport = document.querySelector('[data-sse-viewport]')!;
    expect(viewport.getAttribute('data-sse-auto-collapse')).toBe('false');
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('false');
    expect(document.querySelector('[data-sse-collapse-hint]')).toBeNull();

    act(() => {
      manager.upsert(makePayload({ id: 'p-1', level: 'progress', title: '导出任务', progress: 40 }));
    });
    expect(viewport.getAttribute('data-sse-auto-collapse')).toBe('false');
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('false');

    // 2. 第 4 条常驻卡片到达（> 默认阈值 3）触发常驻区自动折叠，同期自动消失卡片仍保持完全可见不折叠
    act(() => {
      manager.upsert(makePayload({ id: 'a-1', level: 'alert', title: '核心警报' }));
      manager.upsert(makePayload({ id: 'i-1', level: 'info', title: '实时普通通知' }));
    });
    expect(viewport.getAttribute('data-sse-auto-collapse')).toBe('true');
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('true');
    expect(screen.getByText('共 4 条常驻通知，移入展开全部')).toBeInTheDocument();
    expect(
      document.querySelector('[data-sse-card-wrapper-id="a-1"]')?.getAttribute('data-sse-card-visible')
    ).toBe('true');
    expect(
      document.querySelector('[data-sse-card-wrapper-id="p-1"]')?.getAttribute('data-sse-card-visible')
    ).toBe('false');
    // 自动消失通知区始终可见不折叠
    expect(
      document.querySelector('[data-sse-card-wrapper-id="i-1"]')?.getAttribute('data-sse-card-visible')
    ).toBe('true');

    // 3. 移除常驻卡回落至 2 条，窗口收窄至 240px 触发高度溢出自动折叠，拉高窗口恢复自然展开
    act(() => {
      manager.dismiss('i-1');
      manager.dismiss('a-1');
      manager.dismiss('p-1');
    });
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('false');

    act(() => {
      setWindowInnerHeight(240);
    });
    expect(viewport.getAttribute('data-sse-auto-collapse')).toBe('true');
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('true');
    expect(screen.getByText('共 2 条常驻通知，移入展开全部')).toBeInTheDocument();

    act(() => {
      setWindowInnerHeight(900);
    });
    expect(viewport.getAttribute('data-sse-auto-collapse')).toBe('false');
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('false');

    act(() => {
      manager.dispose();
    });
  });

  it('keeps card ResizeObserver subscriptions stable across 50ms countdown ticks without re-observing', () => {
    vi.useFakeTimers();
    const observeSpy = vi.fn();
    const unobserveSpy = vi.fn();
    const disconnectSpy = vi.fn();
    const OriginalResizeObserver = globalThis.ResizeObserver;

    class MockResizeObserver {
      observe = observeSpy;
      unobserve = unobserveSpy;
      disconnect = disconnectSpy;
    }

    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      let now = 2_000_000;
      const manager = new SseNotificationManager({ tickIntervalMs: 50, now: () => now });
      render(<SseNotificationViewport manager={manager} onNavigate={vi.fn()} />);

      act(() => {
        manager.upsert(makePayload({ id: 'stable-info', level: 'info', title: '稳定监听', durationMs: 3000 }));
      });
      expect(observeSpy).toHaveBeenCalledTimes(1);
      expect(unobserveSpy).toHaveBeenCalledTimes(0);

      act(() => {
        now += 500;
        vi.advanceTimersByTime(500);
      });
      expect(observeSpy).toHaveBeenCalledTimes(1);
      expect(unobserveSpy).toHaveBeenCalledTimes(0);

      act(() => {
        manager.dismiss('stable-info');
      });
      expect(unobserveSpy).toHaveBeenCalledTimes(1);

      act(() => {
        manager.dispose();
      });
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it('W1: retains expanded viewport height during 260ms collapse transition so Sonner never overlaps collapsing persistent cards', () => {
    vi.useFakeTimers();
    const manager = new SseNotificationManager({ maxAutoDismissCount: 5 });
    const reportedHeights: number[] = [];

    render(
      <SseNotificationViewport
        manager={manager}
        onNavigate={vi.fn()}
        onHeightChange={(h) => reportedHeights.push(h)}
      />
    );

    act(() => {
      manager.upsert(makePayload({ id: 'w1-a', level: 'alert', title: '警报 1' }));
      manager.upsert(makePayload({ id: 'w1-b', level: 'warning', title: '预警 2' }));
      manager.upsert(makePayload({ id: 'w1-c', level: 'warning', title: '预警 3' }));
      manager.upsert(makePayload({ id: 'w1-d', level: 'progress', title: '任务 4', progress: 50 }));
    });

    const collapsedHeight = reportedHeights[reportedHeights.length - 1] ?? 0;
    expect(collapsedHeight).toBeGreaterThan(0);

    const viewport = document.querySelector('[data-sse-viewport]')!;
    fireEvent.mouseEnter(viewport);
    const expandedHeight = reportedHeights[reportedHeights.length - 1] ?? 0;
    expect(expandedHeight).toBeGreaterThan(collapsedHeight);

    reportedHeights.length = 0;
    fireEvent.mouseLeave(viewport);
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('true');

    act(() => {
      vi.advanceTimersByTime(12);
    });
    expect(reportedHeights).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(188);
    });
    expect(reportedHeights).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(reportedHeights[reportedHeights.length - 1]).toBe(collapsedHeight);

    act(() => {
      manager.dispose();
    });
  });

  it('W2: merges hover and focus-within independently so mouseleave while focused and blur while hovered both keep persistent stack expanded and countdown paused', () => {
    vi.useFakeTimers();
    let now = 3_000_000;
    const manager = new SseNotificationManager({ maxAutoDismissCount: 5, tickIntervalMs: 50, now: () => now });

    render(
      <div>
        <button type="button">外部按钮</button>
        <SseNotificationViewport manager={manager} onNavigate={vi.fn()} />
      </div>
    );

    act(() => {
      manager.upsert(makePayload({ id: 'w2-alert', level: 'alert', title: '警报 1' }));
      manager.upsert(
        makePayload({
          id: 'w2-warn',
          level: 'warning',
          title: '预警 2',
          action: { label: '检查详情', to: '/ops/operation-logs' },
        })
      );
      manager.upsert(makePayload({ id: 'w2-warn-3', level: 'warning', title: '预警 3' }));
      manager.upsert(makePayload({ id: 'w2-prog-4', level: 'progress', title: '任务 4', progress: 30 }));
      manager.upsert(makePayload({ id: 'w2-info-1', level: 'info', title: '自动消失 1', durationMs: 2000 }));
    });

    const viewport = document.querySelector('[data-sse-viewport]')!;
    const inspectBtn = screen.getByRole('button', { name: '检查详情', hidden: true });
    const outsideBtn = screen.getByRole('button', { name: '外部按钮' });

    fireEvent.focus(inspectBtn);
    fireEvent.mouseEnter(viewport);
    fireEvent.mouseLeave(viewport);

    expect(viewport.getAttribute('data-sse-collapsed')).toBe('false');
    expect(viewport.getAttribute('data-sse-expanded')).toBe('true');
    expect(manager.isPaused()).toBe(true);
    expect(
      document.querySelector('[data-sse-card-wrapper-id="w2-warn"]')?.getAttribute('aria-hidden')
    ).toBe('false');

    act(() => {
      now += 3000;
      vi.advanceTimersByTime(3000);
    });
    expect(manager.getSnapshot()).toHaveLength(5);

    fireEvent.blur(inspectBtn, { relatedTarget: outsideBtn });
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('true');
    expect(manager.isPaused()).toBe(false);

    fireEvent.mouseEnter(viewport);
    fireEvent.focus(inspectBtn);
    fireEvent.blur(inspectBtn, { relatedTarget: outsideBtn });

    expect(viewport.getAttribute('data-sse-collapsed')).toBe('false');
    expect(viewport.getAttribute('data-sse-expanded')).toBe('true');
    expect(manager.isPaused()).toBe(true);

    fireEvent.mouseLeave(viewport);
    expect(viewport.getAttribute('data-sse-collapsed')).toBe('true');
    expect(manager.isPaused()).toBe(false);

    act(() => {
      manager.dispose();
    });
  });

  it('reserves viewport space below expanded scrollable persistent list for active auto-dismiss cards', () => {
    const manager = new SseNotificationManager({ maxAutoDismissCount: 4 });
    render(<SseNotificationViewport manager={manager} onNavigate={vi.fn()} />);

    act(() => {
      setWindowInnerHeight(600);
      for (let i = 1; i <= 8; i += 1) {
        manager.upsert(makePayload({ id: `p-many-${i}`, level: 'warning', title: `常驻预警 ${i}` }));
      }
    });

    const scrollShell = document.querySelector('[data-sse-scroll-shell]') as HTMLElement;
    const withoutAutoMaxHeight = Number.parseInt(scrollShell.style.maxHeight, 10);
    expect(withoutAutoMaxHeight).toBe(504);

    // 新增 1 条自动消失通知后，常驻滚动容器 maxHeight 主动收缩预留底部空间，确保自动消失卡留在视口内
    act(() => {
      manager.upsert(makePayload({ id: 'auto-keep-visible', level: 'info', title: '实时推送' }));
    });
    const withAutoMaxHeight = Number.parseInt(scrollShell.style.maxHeight, 10);
    expect(withAutoMaxHeight).toBeLessThan(withoutAutoMaxHeight);
    expect(withAutoMaxHeight).toBe(504 - 104 - 10);

    act(() => {
      manager.dispose();
    });
  });

  it('bounds overall region and scrolls automatic notifications in a 600px window while keeping alert pinned on top and automatic cards unfolded', () => {
    const manager = new SseNotificationManager({ maxAutoDismissCount: 4 });
    const reportedHeights: number[] = [];
    render(
      <SseNotificationViewport
        manager={manager}
        onNavigate={vi.fn()}
        onHeightChange={(h) => reportedHeights.push(h)}
      />
    );

    // 复现 600px 窗口 + 4 条常驻（折叠约 152px）+ 4 条自动消失（446px，原总高 608px 溢出无滚动路径）
    act(() => {
      setWindowInnerHeight(600);
      manager.upsert(makePayload({ id: 'sm-alert', level: 'alert', title: '置顶警报' }));
      manager.upsert(makePayload({ id: 'sm-w1', level: 'warning', title: '预警 1' }));
      manager.upsert(makePayload({ id: 'sm-w2', level: 'warning', title: '预警 2' }));
      manager.upsert(makePayload({ id: 'sm-p1', level: 'progress', title: '任务 1', progress: 50 }));
      manager.upsert(makePayload({ id: 'sm-i1', level: 'info', title: '实时消息 1' }));
      manager.upsert(makePayload({ id: 'sm-i2', level: 'info', title: '实时消息 2' }));
      manager.upsert(makePayload({ id: 'sm-i3', level: 'info', title: '实时消息 3' }));
      manager.upsert(makePayload({ id: 'sm-i4', level: 'info', title: '实时消息 4' }));
    });

    const viewport = document.querySelector('[data-sse-viewport]') as HTMLElement;
    const persistentSection = document.querySelector('[data-sse-persistent-section]') as HTMLElement;
    const autoList = document.querySelector('[data-sse-auto-dismiss-list]') as HTMLElement;

    // 整体外框严格受限于可用视口高度（504px < 600px），上报高度绝不超出
    expect(viewport.style.maxHeight).toBe('504px');
    expect(reportedHeights[reportedHeights.length - 1]).toBeLessThanOrEqual(504);

    // 警报常驻区始终居顶不收缩，自动消失区永不折叠且启用纵向滚动，总高不超过可用视口
    expect(persistentSection.className).toContain('shrink-0');
    expect(
      document.querySelector('[data-sse-card-wrapper-id="sm-alert"]')?.getAttribute('data-sse-card-visible')
    ).toBe('true');
    const autoMaxHeight = Number.parseInt(autoList.style.maxHeight, 10);
    expect(autoMaxHeight).toBeLessThanOrEqual(504 - 152 - 10);
    expect(autoList.className).toContain('overflow-y-auto');
    expect(
      autoList.querySelectorAll('[data-sse-card-wrapper][data-sse-card-visible="true"]')
    ).toHaveLength(4);

    // 鼠标移入展开常驻区后，两区仍共同受限于 504px 且各自独立滚动不溢出
    fireEvent.mouseEnter(viewport);
    const expandedScrollShell = document.querySelector('[data-sse-scroll-shell]') as HTMLElement;
    const expandedPersistentMax = Number.parseInt(expandedScrollShell.style.maxHeight, 10);
    const expandedAutoMax = Number.parseInt(autoList.style.maxHeight, 10);
    expect(expandedPersistentMax + 10 + expandedAutoMax).toBeLessThanOrEqual(504);
    expect(expandedScrollShell.className).toContain('overflow-y-auto');
    expect(autoList.className).toContain('overflow-y-auto');

    act(() => {
      manager.dispose();
    });
  });
});
