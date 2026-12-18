import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { useAuth, type AuthUser } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { createModuleRegistry } from '@/common/module/registry';
import {
  useSseTopic,
  type SseClientOptions,
  type SseManagedClient,
  type SseNotificationPayload,
} from '@/common/sse';
import { formatTimeShort } from '@/common/utils/dateTime';
import { appModules } from '@/modules';

function makeAdmin(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: '10',
    username: 'alice',
    nickname: '爱丽丝',
    email: null,
    phone: null,
    deptId: null,
    deptName: null,
    isSuperAdmin: true,
    permissions: ['system:user:list', 'ops:operation-log:list'],
    menus: [],
    dataScope: { all: true, deptIds: [], selfOnly: false },
    ...overrides,
  };
}

function makePayload(
  overrides: Partial<SseNotificationPayload> &
    Pick<SseNotificationPayload, 'id' | 'level' | 'title'>
): SseNotificationPayload {
  const isAuto = overrides.level === 'info' || overrides.level === 'success';
  return {
    content: `${overrides.title} 正文`,
    createdAt: '2026-12-15T10:30:00+08:00',
    category: null,
    topic: null,
    durationMs: isAuto ? 5000 : null,
    progress: overrides.level === 'progress' ? 35 : null,
    action: null,
    ...overrides,
  };
}

describe('SSE notification integration with real Sonner Toaster, AuthProvider, and useSseTopic', () => {
  afterEach(() => {
    notify.dismiss();
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('pins alert on top, expands >3 SSE cards on hover, and shifts real Sonner Toaster below without overlap', async () => {
    const capturedClients: Array<{ opts: SseClientOptions; stopped: boolean }> = [];
    const createClient = (opts: SseClientOptions): SseManagedClient => {
      const entry = { opts, stopped: false };
      capturedClients.push(entry);
      return {
        start: () => undefined,
        stop: () => {
          entry.stopped = true;
        },
      };
    };

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok-mix-1', user: makeAdmin() }}
        sseCreateChannel={() => null}
        sseCreateClient={createClient}
      >
        <div>工作台正文</div>
      </AppProviders>
    );

    expect(capturedClients).toHaveLength(1);
    const activeClient = capturedClients[0]!;

    // 1. 先推入 4 条常驻通知（1 alert + 2 warning + 1 progress，触发常驻区折叠）+ 2 条自动消失 info（永不折叠）
    act(() => {
      activeClient.opts.onNotification?.(
        makePayload({ id: 'a-1', level: 'alert', title: '高危风控警报' })
      );
      activeClient.opts.onNotification?.(
        makePayload({ id: 'w-1', level: 'warning', title: '队列积压预警' })
      );
      activeClient.opts.onNotification?.(
        makePayload({ id: 'w-2', level: 'warning', title: '磁盘水位预警' })
      );
      activeClient.opts.onNotification?.(
        makePayload({ id: 'p-1', level: 'progress', title: '导出任务', progress: 40 })
      );
      activeClient.opts.onNotification?.(
        makePayload({ id: 'i-1', level: 'info', title: 'SPI 广告 1' })
      );
      activeClient.opts.onNotification?.(
        makePayload({ id: 'i-2', level: 'info', title: 'SPI 广告 2' })
      );
    });

    // 2. 紧接着触发多条常规 Sonner notify.success 操作提示
    act(() => {
      notify.success('保存配置成功 1');
      notify.success('保存配置成功 2');
      notify.success('保存配置成功 3');
      notify.success('保存配置成功 4');
    });

    // 3. 常驻区超过 3 条自动折叠且警报稳居首位展示 HH:mm 时间，自动消失 info 始终可见不折叠，真实 Sonner Toaster 自动向下偏移
    const viewport = document.querySelector('[data-sse-viewport]');
    expect(viewport).not.toBeNull();
    expect(viewport?.getAttribute('data-sse-auto-collapse')).toBe('true');
    expect(viewport?.getAttribute('data-sse-collapsed')).toBe('true');
    expect(
      document.querySelector('[data-sse-card-wrapper-id="a-1"]')?.getAttribute('data-sse-card-visible')
    ).toBe('true');
    expect(
      document.querySelector('[data-sse-card-wrapper-id="p-1"]')?.getAttribute('data-sse-card-visible')
    ).toBe('false');
    expect(
      document.querySelector('[data-sse-card-wrapper-id="i-1"]')?.getAttribute('data-sse-card-visible')
    ).toBe('true');
    expect(
      document.querySelector('[data-sse-card-wrapper-id="i-2"]')?.getAttribute('data-sse-card-visible')
    ).toBe('true');
    const alertTimeEl = document.querySelector('[data-sse-id="a-1"] time[data-sse-time]');
    expect(alertTimeEl?.textContent).toBe(formatTimeShort('2026-12-15T10:30:00+08:00'));

    expect(screen.getByText('高危风控警报')).toBeInTheDocument();
    expect(await screen.findByText('保存配置成功 4')).toBeInTheDocument();

    const toaster = document.querySelector('[data-sonner-toaster]') as HTMLElement | null;
    expect(toaster).not.toBeNull();
    const collapsedOffsetTop = Number.parseInt(
      toaster?.style.getPropertyValue('--offset-top') ?? '',
      10
    );
    expect(collapsedOffsetTop).toBeGreaterThan(100);

    // 4. 鼠标移入 SSE 堆栈平滑展开全部 6 条卡片（常驻 4 条 + 自动消失 2 条），Toaster 随展开高度同步下移
    fireEvent.mouseEnter(viewport!);
    expect(viewport?.getAttribute('data-sse-collapsed')).toBe('false');
    expect(viewport?.getAttribute('data-sse-expanded')).toBe('true');
    expect(document.querySelectorAll('[data-sse-notification-card]')).toHaveLength(6);
    expect(
      document.querySelectorAll('[data-sse-card-wrapper][data-sse-card-visible="true"]')
    ).toHaveLength(6);
    const expandedOffsetTop = Number.parseInt(
      toaster?.style.getPropertyValue('--offset-top') ?? '',
      10
    );
    expect(expandedOffsetTop).toBeGreaterThan(collapsedOffsetTop);
  });

  it('logs out immediately to /login on session_revoked, isolates session switches, and cleans up useSseTopic on unmount', async () => {
    const registry = createModuleRegistry(appModules);
    const capturedClients: Array<{ opts: SseClientOptions; stopped: boolean }> = [];
    const createClient = (opts: SseClientOptions): SseManagedClient => {
      const entry = { opts, stopped: false };
      capturedClients.push(entry);
      return {
        start: () => undefined,
        stop: () => {
          entry.stopped = true;
        },
      };
    };

    const spiEvents: SseNotificationPayload[] = [];

    function SpiSubscriberProbe() {
      useSseTopic('spi.ad.media', (payload) => {
        spiEvents.push(payload);
      });
      return <div data-testid="spi-probe">SPI 监听器已挂载</div>;
    }

    function Harness() {
      const { setSession } = useAuth();
      const [showProbe, setShowProbe] = useState(true);
      return (
        <div>
          {showProbe ? <SpiSubscriberProbe /> : null}
          <button type="button" onClick={() => setShowProbe(false)}>
            卸载主题监听
          </button>
          <button
            type="button"
            onClick={() => setSession('tok-user-b', makeAdmin({ id: '20', username: 'bob' }))}
          >
            切换账号 B
          </button>
          <AppRoutes registry={registry} />
        </div>
      );
    }

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok-user-a', user: makeAdmin({ id: '10', username: 'alice' }) }}
        sseCreateChannel={() => null}
        sseCreateClient={createClient}
      >
        <MemoryRouter initialEntries={['/']}>
          <Harness />
        </MemoryRouter>
      </AppProviders>
    );

    expect(capturedClients).toHaveLength(1);
    const clientA = capturedClients[0]!;

    // 1. 匹配 topic 触发 useSseTopic 回调，不匹配 topic 不触发
    act(() => {
      clientA.opts.onNotification?.(
        makePayload({
          id: 'spi-1',
          level: 'info',
          title: 'SPI 同步',
          topic: 'spi.ad.media',
        })
      );
      clientA.opts.onNotification?.(
        makePayload({
          id: 'other-1',
          level: 'alert',
          title: '账号 A 未关闭警报',
          topic: 'ops.other',
        })
      );
    });
    expect(spiEvents).toHaveLength(1);
    expect(spiEvents[0]?.id).toBe('spi-1');
    expect(screen.getByText('账号 A 未关闭警报')).toBeInTheDocument();

    // 2. 卸载组件后不再触发已卸载的 topic 回调
    fireEvent.click(screen.getByRole('button', { name: '卸载主题监听' }));
    act(() => {
      clientA.opts.onNotification?.(
        makePayload({
          id: 'spi-2',
          level: 'info',
          title: 'SPI 同步 2',
          topic: 'spi.ad.media',
        })
      );
    });
    expect(spiEvents).toHaveLength(1);

    // 3. 切换至账号 B：旧连接立即 stop，账号 A 残留的常驻警报立即清空绝不串台
    fireEvent.click(screen.getByRole('button', { name: '切换账号 B' }));
    await waitFor(() => expect(capturedClients).toHaveLength(2));
    expect(clientA.stopped).toBe(true);
    expect(screen.queryByText('账号 A 未关闭警报')).not.toBeInTheDocument();

    // 4. 账号 B 收到 session_revoked(kicked)：清空通知、停止连接、提示被踢并立即跳转 /login
    const clientB = capturedClients[1]!;
    act(() => {
      clientB.opts.onNotification?.(
        makePayload({ id: 'b-warn', level: 'warning', title: '账号 B 预警' })
      );
    });
    expect(screen.getByText('账号 B 预警')).toBeInTheDocument();

    act(() => {
      clientB.opts.onSessionRevoked?.({
        reason: 'kicked',
        revokedAt: '2026-12-15T10:35:00+08:00',
      });
    });

    expect(clientB.stopped).toBe(true);
    expect(screen.queryByText('账号 B 预警')).not.toBeInTheDocument();
    expect(await screen.findByText('bird-admin 管理后台登录')).toBeInTheDocument();
    expect(
      await screen.findByText('当前账号已被管理员强制下线，请重新登录')
    ).toBeInTheDocument();
  });
});
