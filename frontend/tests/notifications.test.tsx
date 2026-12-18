import { QueryClient, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { useAuth, type AuthUser } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { notifyBoundUnauthorized } from '@/common/http/authBridge';
import { ApiAuthError } from '@/common/http/errors';
import { createModuleRegistry } from '@/common/module/registry';
import { appModules } from '@/modules';

function okEnvelope<T>(data: T): Response {
  return new Response(JSON.stringify({ code: 0, msg: 'ok', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-notify-test' },
  });
}

function makeSuperUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: '1',
    username: 'admin',
    nickname: '总管理员',
    email: null,
    phone: null,
    deptId: null,
    deptName: null,
    isSuperAdmin: true,
    permissions: ['system:user:list'],
    menus: [],
    dataScope: { all: true, deptIds: [], selfOnly: false },
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Global top-right notifications (notify + Sonner Toaster)', () => {
  afterEach(() => {
    notify.dismiss();
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('mounts Toaster at top-right without close button and renders login welcome from backend SSE rather than hardcoded frontend toast', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/v1/auth/login')) {
        return Promise.resolve(
          okEnvelope({
            access_token: 'tok-welcome-1',
            token_type: 'Bearer',
            expires_in: 86400,
            user: {
              id: 1,
              username: 'admin',
              nickname: '总管理员',
              email: null,
              phone: null,
              dept_id: null,
              status: 1,
              is_super_admin: true,
              permissions: [],
              menus: [],
              last_login_at: '2026-12-13T14:00:00+08:00',
            },
          })
        );
      }
      return Promise.resolve(okEnvelope([]));
    });

    const successSpy = vi.spyOn(notify, 'success');
    render(
      <AppProviders
        queryClient={new QueryClient()}
        disableAutoHydrate
        sseCreateChannel={() => null}
        sseCreateClient={(opts) => ({
          start: () => {
            opts.onNotification?.({
              id: 'sse-login-welcome-1',
              level: 'success',
              title: '登录成功',
              content: '欢迎回来，总管理员',
              createdAt: '2026-12-16T11:30:00+08:00',
              category: '登录提醒',
              topic: null,
              durationMs: 4000,
              progress: null,
              action: null,
            });
          },
          stop: () => undefined,
        })}
      >
        <MemoryRouter initialEntries={['/login']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.type(screen.getByLabelText('用户名'), 'admin');
    await user.type(screen.getByLabelText('密码'), 'AdminPass#2026');
    await user.click(screen.getByRole('button', { name: '登录' }));

    expect(await screen.findByText('bird-admin 管理后台基座已就绪')).toBeInTheDocument();
    expect(await screen.findByText('欢迎回来，总管理员')).toBeInTheDocument();
    expect(successSpy).not.toHaveBeenCalledWith('登录成功！欢迎回来', expect.anything());

    act(() => {
      notify.success('配置已保存');
    });
    expect(await screen.findByText('配置已保存')).toBeInTheDocument();

    const toaster = document.querySelector('[data-sonner-toaster]');
    expect(toaster).not.toBeNull();
    expect(toaster?.getAttribute('data-y-position')).toBe('top');
    expect(toaster?.getAttribute('data-x-position')).toBe('right');
    expect(document.querySelector('[data-close-button]')).toBeNull();
  });

  it('does not leak stale logout toast or /login redirect into a newly logged-in session when server logout resolves slowly', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    const slowLogout = createDeferred<void>();

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/v1/auth/login')) {
        return Promise.resolve(
          okEnvelope({
            access_token: 'tok-relogin-2',
            token_type: 'Bearer',
            expires_in: 86400,
            user: {
              id: 2,
              username: 'bob',
              nickname: '鲍勃',
              email: null,
              phone: null,
              dept_id: null,
              status: 1,
              is_super_admin: true,
              permissions: [],
              menus: [],
              last_login_at: '2026-12-13T17:00:00+08:00',
            },
          })
        );
      }
      return Promise.resolve(okEnvelope([]));
    });

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok-logout-slow', user: makeSuperUser() }}
        performLogout={() => slowLogout.promise}
      >
        <MemoryRouter initialEntries={['/']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 1. 点击退出登录：本地会话立即清空并跳转登录页，同时弹出「已退出登录」
    await user.click(screen.getByRole('button', { name: '账号菜单' }));
    await user.click(await screen.findByRole('menuitem', { name: '退出登录' }));
    expect(await screen.findByText('bird-admin 管理后台登录')).toBeInTheDocument();
    expect(await screen.findByText('已退出登录')).toBeInTheDocument();

    // 2. 在旧服务端登出请求仍未返回时立即重新登录进入新会话
    const successSpy = vi.spyOn(notify, 'success');
    await user.type(screen.getByLabelText('用户名'), 'bob');
    await user.type(screen.getByLabelText('密码'), 'BobPass#2026');
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByText('bird-admin 管理后台基座已就绪')).toBeInTheDocument();

    // 3. 旧服务端登出请求此时才慢速完成：绝不能在新会话再次弹出「已退出登录」或把新会话踢回 /login
    successSpy.mockClear();
    await act(async () => {
      slowLogout.resolve();
      await Promise.resolve();
    });
    expect(successSpy).not.toHaveBeenCalledWith('已退出登录', expect.anything());
    expect(screen.getByText('bird-admin 管理后台基座已就绪')).toBeInTheDocument();
    expect(screen.queryByText('bird-admin 管理后台登录')).not.toBeInTheDocument();

    notify.dismiss();
    cleanup();

    // 4. 运行时 401 会话过期弹出「登录状态已过期，请重新登录」，旧会话迟到 401 不误弹提示
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok-current', user: makeSuperUser() }}
      >
        <MemoryRouter initialEntries={['/']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    act(() => {
      notifyBoundUnauthorized(new ApiAuthError('Stale', 40100, null), 'tok-old-stale');
    });
    expect(screen.queryByText('登录状态已过期，请重新登录')).not.toBeInTheDocument();

    act(() => {
      notifyBoundUnauthorized(new ApiAuthError('Expired', 40100, null), 'tok-current');
    });
    expect(await screen.findByText('bird-admin 管理后台登录')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText('登录状态已过期，请重新登录')).toBeInTheDocument()
    );
  });

  it('useManualRefetch suppresses stale success/error toasts on real QueryObserver cancel, unmount, and session epoch switch', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const successSpy = vi.spyOn(notify, 'success');
    const errorSpy = vi.spyOn(notify, 'error');

    let callCount = 0;
    let pendingRefetch = createDeferred<string>();

    function RefreshProbe() {
      const { setSession } = useAuth();
      const queryKey = ['demo', 'manual-refetch'] as const;
      const query = useQuery({
        queryKey,
        queryFn: ({ signal }) => {
          callCount += 1;
          if (callCount === 1) {
            return Promise.resolve('initial-cached-data');
          }
          const deferred = createDeferred<string>();
          pendingRefetch = deferred;
          signal.addEventListener('abort', () => {
            deferred.reject(new DOMException('Aborted', 'AbortError'));
          });
          return deferred.promise;
        },
      });
      const handleRefresh = useManualRefetch(query.refetch, {
        queryKey,
        id: 'refresh-probe',
        successMessage: '列表已刷新',
        errorMessage: '刷新失败',
      });

      return (
        <div>
          <span data-testid="probe-data">{query.data ?? 'loading'}</span>
          <button type="button" onClick={() => void handleRefresh()}>
            手动刷新
          </button>
          <button
            type="button"
            onClick={() => setSession('tok-new-epoch', makeSuperUser({ id: '9', username: 'other' }))}
          >
            切换会话
          </button>
        </div>
      );
    }

    const { unmount } = render(
      <AppProviders
        queryClient={queryClient}
        initialSession={{ token: 'tok-epoch-1', user: makeSuperUser() }}
      >
        <RefreshProbe />
      </AppProviders>
    );

    expect(await screen.findByText('initial-cached-data')).toBeInTheDocument();

    // 1. 已有旧缓存时点击手动刷新 -> 真实 QueryObserver 取消请求 -> 绝不能误弹「列表已刷新」或「刷新失败」
    await user.click(screen.getByRole('button', { name: '手动刷新' }));
    await waitFor(() => expect(callCount).toBe(2));
    await act(async () => {
      await queryClient.cancelQueries({ queryKey: ['demo', 'manual-refetch'] });
    });
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    // 2. 手动刷新正常完成 -> 弹出「列表已刷新」
    await user.click(screen.getByRole('button', { name: '手动刷新' }));
    await waitFor(() => expect(callCount).toBe(3));
    await act(async () => {
      pendingRefetch.resolve('fresh-data');
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(successSpy).toHaveBeenCalledWith('列表已刷新', { id: 'refresh-probe' })
    );

    // 3. 真实网络异常 -> 弹出「刷新失败」；401 ApiAuthError 不重复弹「刷新失败」
    successSpy.mockClear();
    errorSpy.mockClear();
    await user.click(screen.getByRole('button', { name: '手动刷新' }));
    await waitFor(() => expect(callCount).toBe(4));
    await act(async () => {
      pendingRefetch.reject(new Error('Network down'));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith('刷新失败', { id: 'refresh-probe' })
    );

    errorSpy.mockClear();
    await user.click(screen.getByRole('button', { name: '手动刷新' }));
    await waitFor(() => expect(callCount).toBe(5));
    await act(async () => {
      pendingRefetch.reject(new ApiAuthError('Expired', 40100, null));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(errorSpy).not.toHaveBeenCalled();

    // 4. 在途刷新期间切换会话 -> 即使旧请求随后 resolve，也不得在新会话弹出提示
    successSpy.mockClear();
    await user.click(screen.getByRole('button', { name: '手动刷新' }));
    await waitFor(() => expect(callCount).toBe(6));
    const staleSessionDeferred = pendingRefetch;
    await user.click(screen.getByRole('button', { name: '切换会话' }));
    await act(async () => {
      staleSessionDeferred.resolve('late-old-session-data');
      await Promise.resolve();
    });
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    // 5. 在途刷新期间离开页面卸载 -> 取消后绝不误弹提示
    await user.click(screen.getByRole('button', { name: '手动刷新' }));
    await waitFor(() => expect(callCount).toBe(7));
    const unmountedDeferred = pendingRefetch;
    unmount();
    await act(async () => {
      unmountedDeferred.resolve('late-unmounted-data');
      await Promise.resolve();
    });
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
