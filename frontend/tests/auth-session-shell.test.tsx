import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import {
  AUTH_TOKEN_STORAGE_KEY,
  mapBackendAuthUser,
  useAuth,
  type AuthUser,
} from '@/common/auth/AuthProvider';
import { sanitizeRedirectPath } from '@/common/auth/RouteGuard';
import { notifyBoundUnauthorized } from '@/common/http/authBridge';
import { createHttpClient } from '@/common/http/client';
import { ApiAuthError, ApiError } from '@/common/http/errors';
import { createModuleRegistry } from '@/common/module/registry';
import type { ModuleDefinition } from '@/common/module/types';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

const shellTestModule: ModuleDefinition = {
  name: 'shell-test',
  permissions: ['system:user:list'],
  publicRoutes: [
    {
      path: '/login',
      element: (
        <div>
          <h1>Login View</h1>
          <LocationProbe />
        </div>
      ),
    },
  ],
  menus: [
    { key: 'users', label: '管理员管理', path: '/system/users', permission: 'system:user:list', order: 1 },
  ],
  routes: [
    { path: '/system/users', permission: 'system:user:list', element: <div>Users Protected Page</div> },
  ],
  accountActions: [
    {
      key: 'change-password',
      label: '修改密码',
      order: 1,
      renderDialog: ({ open, onOpenChange }) =>
        open ? (
          <div role="dialog">
            <span>Change Password Slot</span>
            <button type="button" onClick={() => onOpenChange(false)}>
              Close Slot
            </button>
          </div>
        ) : null,
    },
  ],
};

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

describe('ModuleRegistry publicRoutes & accountActions + httpClient skipUnauthorizedHandler', () => {
  it('aggregates publicRoutes and accountActions and rejects duplicates', () => {
    const registry = createModuleRegistry([shellTestModule]);
    expect(registry.publicRoutes).toHaveLength(1);
    expect(registry.accountActions).toHaveLength(1);

    expect(() =>
      createModuleRegistry([
        shellTestModule,
        {
          name: 'conflict-pub',
          routes: [],
          publicRoutes: [{ path: '/login', element: <div /> }],
          menus: [],
          permissions: [],
        },
      ])
    ).toThrow(/Duplicate frontend public route path/);

    expect(() =>
      createModuleRegistry([
        shellTestModule,
        {
          name: 'conflict-action',
          routes: [],
          menus: [],
          accountActions: [{ key: 'change-password', label: '重复', renderDialog: () => null }],
          permissions: [],
        },
      ])
    ).toThrow(/Duplicate frontend account action key/);
  });

  it('skips global onUnauthorized when skipUnauthorizedHandler is true and forwards requestToken otherwise', async () => {
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ code: 40100, msg: 'Unauthorized', data: null }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-401' },
      })
    );
    const client = createHttpClient({
      baseUrl: '',
      getToken: () => 'tok-active',
      onUnauthorized,
      fetchImpl: fetchMock,
    });

    await expect(
      client.post('/api/v1/auth/login', { username: 'a', password: 'b' }, { skipUnauthorizedHandler: true })
    ).rejects.toBeInstanceOf(ApiAuthError);
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(client.get('/api/v1/system/users')).rejects.toBeInstanceOf(ApiAuthError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(onUnauthorized.mock.calls[0]?.[1]).toBe('tok-active');
  });
});

describe('AuthProvider hydration, retry, epoch race protection, and RouteGuard redirect sanitization', () => {
  it('sanitizes redirect paths to prevent open redirect attacks', () => {
    expect(sanitizeRedirectPath('/system/users?page=2')).toBe('/system/users?page=2');
    expect(sanitizeRedirectPath('//evil.example/phish')).toBe('/');
    expect(sanitizeRedirectPath('https://evil.example')).toBe('/');
    expect(sanitizeRedirectPath('/\\evil.example')).toBe('/');
    expect(sanitizeRedirectPath('/login?redirect=/system/users')).toBe('/');
  });

  it('auto-hydrates from localStorage, maps is_super_admin to isSuperAdmin, and supports 5xx retry while preserving token', async () => {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'persisted-super-token');
    const registry = createModuleRegistry([shellTestModule]);
    const user = userEvent.setup();

    let attempt = 0;
    const fetchCurrentUser = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new ApiError('Server temporarily unavailable', 503, 50300, 'req-503-hydrate');
      }
      return mapBackendAuthUser({
        id: 1,
        username: 'admin',
        nickname: '超级管理员',
        is_super_admin: true,
        permissions: [],
        last_login_at: '2026-12-04T12:00:00+08:00',
      });
    });

    render(
      <AppProviders fetchCurrentUser={fetchCurrentUser}>
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 首次恢复 503：展示可重试错误态，且保留 localStorage 中的凭证
    expect(await screen.findByText('会话恢复失败')).toBeInTheDocument();
    expect(screen.getByText('Request ID: req-503-hydrate')).toBeInTheDocument();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('persisted-super-token');

    // 点击重试后成功恢复，超级管理员直接通过权限校验渲染受保护页面
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('Users Protected Page')).toBeInTheDocument();
    expect(screen.getByText('超级管理员')).toBeInTheDocument();
    expect(screen.getByText('超管')).toBeInTheDocument();

    // 点击侧边栏底部账号菜单，打开经模块注册表聚合的「修改密码」动作弹窗
    await user.click(screen.getByRole('button', { name: '账号菜单' }));
    await user.click(await screen.findByRole('menuitem', { name: '修改密码' }));
    expect(screen.getByText('Change Password Slot')).toBeInTheDocument();
  });

  it('clears token and redirects to /login with safe redirect on 401 hydration failure', async () => {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'expired-token');
    const registry = createModuleRegistry([shellTestModule]);

    const fetchCurrentUser = vi.fn(async () => {
      throw new ApiAuthError('Session expired', 40100, 'req-401-me');
    });

    render(
      <AppProviders fetchCurrentUser={fetchCurrentUser}>
        <MemoryRouter initialEntries={['/system/users?page=3']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Login View')).toBeInTheDocument();
    expect(screen.getByTestId('location-probe').textContent).toBe('/login?redirect=%2Fsystem%2Fusers%3Fpage%3D3');
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('clears React Query cache on account switch/logout and ignores stale 401 or stale /me from previous session', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['system', 'users'], { items: [{ id: 1 }] });

    const user = userEvent.setup();
    const performLogout = vi.fn(async () => {});

    const deferred: { resolve: ((value: AuthUser) => void) | null } = { resolve: null };
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'old-token-A');
    const fetchCurrentUser = vi.fn(
      () =>
        new Promise<AuthUser>((resolve) => {
          deferred.resolve = resolve;
        })
    );

    function SessionSwitchHarness() {
      const auth = useAuth();
      return (
        <div>
          <span data-testid="auth-user">{auth.user?.username ?? 'none'}</span>
          <button
            type="button"
            onClick={() =>
              auth.setSession('new-token-B', {
                id: '2',
                username: 'bob',
                permissions: ['system:user:list'],
              })
            }
          >
            Switch To Bob
          </button>
          <button type="button" onClick={() => void auth.logout()}>
            Do Logout
          </button>
        </div>
      );
    }

    render(
      <AppProviders
        queryClient={queryClient}
        fetchCurrentUser={fetchCurrentUser}
        performLogout={performLogout}
      >
        <SessionSwitchHarness />
      </AppProviders>
    );

    // 切换至账号 B：必须清空旧账号缓存
    await user.click(screen.getByRole('button', { name: 'Switch To Bob' }));
    expect(screen.getByTestId('auth-user').textContent).toBe('bob');
    expect(queryClient.getQueryData(['system', 'users'])).toBeUndefined();

    // 旧会话 A 迟到的 /me 响应不得覆盖账号 B
    deferred.resolve?.({ id: '1', username: 'stale-alice', permissions: [] });
    await waitFor(() => {
      expect(screen.getByTestId('auth-user').textContent).toBe('bob');
    });

    // 旧会话 A 迟到的 401 不得清除账号 B 的新会话
    notifyBoundUnauthorized(new ApiAuthError('Stale 401'), 'old-token-A');
    expect(screen.getByTestId('auth-user').textContent).toBe('bob');

    // 主动退出登录调用服务端登出接口并清空本地与查询缓存
    queryClient.setQueryData(['system', 'users'], { items: [{ id: 2 }] });
    await user.click(screen.getByRole('button', { name: 'Do Logout' }));
    await waitFor(() => {
      expect(screen.getByTestId('auth-user').textContent).toBe('none');
    });
    expect(performLogout).toHaveBeenCalledWith('new-token-B');
    expect(queryClient.getQueryData(['system', 'users'])).toBeUndefined();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('switches theme via topbar DropdownMenu and logs out via AdminLayout account menu', async () => {
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.style.colorScheme = '';

    const user = userEvent.setup();
    const registry = createModuleRegistry([shellTestModule]);
    const queryClient = new QueryClient();
    queryClient.setQueryData(['system', 'users'], { items: [{ id: 1 }] });
    const performLogout = vi.fn(async () => {});

    render(
      <AppProviders
        defaultTheme="light"
        queryClient={queryClient}
        performLogout={performLogout}
        initialSession={{
          token: 'shell-logout-tok',
          user: { id: '1', username: 'admin', nickname: '总管理员', permissions: [], isSuperAdmin: true },
        }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Users Protected Page')).toBeInTheDocument();

    // 1. 通过 AdminLayout 顶栏「切换主题」下拉菜单切换深色 / 浅色 / 跟随系统
    await user.click(screen.getByRole('button', { name: '切换主题' }));
    await user.click(await screen.findByRole('menuitem', { name: '深色' }));
    await waitFor(() => {
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(window.localStorage.getItem('theme')).toBe('dark');
    });

    await user.click(screen.getByRole('button', { name: '切换主题' }));
    await user.click(await screen.findByRole('menuitem', { name: '浅色' }));
    await waitFor(() => {
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(window.localStorage.getItem('theme')).toBe('light');
    });

    await user.click(screen.getByRole('button', { name: '切换主题' }));
    await user.click(await screen.findByRole('menuitem', { name: '跟随系统' }));
    await waitFor(() => {
      expect(window.localStorage.getItem('theme')).toBe('system');
    });

    // 2. 通过侧边栏底部账号菜单点击「退出登录」，清空缓存与凭证并跳转至 /login
    await user.click(screen.getByRole('button', { name: '账号菜单' }));
    await user.click(await screen.findByRole('menuitem', { name: '退出登录' }));

    expect(await screen.findByText('Login View')).toBeInTheDocument();
    expect(performLogout).toHaveBeenCalledWith('shell-logout-tok');
    expect(queryClient.getQueryData(['system', 'users'])).toBeUndefined();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
  });
});
