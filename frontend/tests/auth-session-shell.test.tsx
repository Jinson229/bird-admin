import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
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

describe('Dynamic multi-level navigation, empty menus semantics, multi-level breadcrumb, and refreshUser()', () => {
  it('distinguishes explicit empty menus [] from omitted menus undefined in mapBackendAuthUser', () => {
    const withEmpty = mapBackendAuthUser({
      id: 1,
      username: 'admin',
      is_super_admin: true,
      permissions: [],
      dept_id: 2,
      dept_name: '总公司',
      menus: [],
    });
    expect(withEmpty.menus).toEqual([]);
    expect(withEmpty.deptName).toBe('总公司');

    const withOmitted = mapBackendAuthUser({
      id: 1,
      username: 'admin',
      is_super_admin: true,
      permissions: [],
    });
    expect(withOmitted.menus).toBeUndefined();
  });

  it('renders backend multi-level SidebarMenuSub with multi-level breadcrumb and never falls back to static menus on menus: []', async () => {
    const multiRouteModule: ModuleDefinition = {
      ...shellTestModule,
      routes: [
        ...shellTestModule.routes,
        { path: '/system/depts', permission: 'system:dept:list', element: <div>Depts Protected Page</div> },
      ],
    };
    const registry = createModuleRegistry([multiRouteModule]);

    // 1. 显式返回多级树形 menus：自动展开所属目录并展示多级面包屑「控制台 > 系统管理 > 部门管理」
    const { unmount } = render(
      <AppProviders
        initialSession={{
          token: 'dyn-tok',
          user: {
            id: '1',
            username: 'admin',
            nickname: '总管理员',
            deptId: '1',
            deptName: '总公司',
            permissions: [],
            isSuperAdmin: true,
            menus: [
              {
                id: '1',
                code: 'system',
                type: 1,
                title: '系统管理',
                icon: 'Settings',
                routePath: null,
                permissionCode: null,
                sort: 10,
                children: [
                  {
                    id: '2',
                    code: 'system.depts',
                    type: 2,
                    title: '部门管理',
                    icon: 'NonExistentIconFallback',
                    routePath: '/system/depts',
                    permissionCode: 'system:dept:list',
                    sort: 20,
                    children: [],
                  },
                ],
              },
            ],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/depts']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Depts Protected Page')).toBeInTheDocument();
    // 侧边栏主导航包含目录与自动展开的子菜单链接（未知图标安全回退 FolderKanban）
    const mainNav = screen.getByLabelText('主导航');
    const deptLink = within(mainNav).getByRole('link', { name: '部门管理' });
    expect(deptLink).toHaveAttribute('href', '/system/depts');
    expect(deptLink.querySelector('svg.lucide-folder-kanban')).not.toBeNull();
    // 顶栏多级面包屑展示 控制台 > 系统管理 > 部门管理
    const breadcrumb = screen.getByRole('navigation', { name: 'breadcrumb' });
    expect(breadcrumb).toHaveTextContent('控制台');
    expect(breadcrumb).toHaveTextContent('系统管理');
    expect(breadcrumb).toHaveTextContent('部门管理');
    unmount();

    // 2. 后端显式返回 menus: [] 时仅渲染「控制台」，绝不回退静态菜单「管理员管理」
    render(
      <AppProviders
        initialSession={{
          token: 'empty-menu-tok',
          user: {
            id: '1',
            username: 'admin',
            nickname: '总管理员',
            permissions: ['system:user:list'],
            isSuperAdmin: true,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    const emptyMainNav = await screen.findByLabelText('主导航');
    expect(within(emptyMainNav).getByRole('link', { name: '控制台' })).toBeInTheDocument();
    expect(within(emptyMainNav).queryByRole('link', { name: '管理员管理' })).not.toBeInTheDocument();
  });

  it('protects refreshUser() against out-of-order concurrent responses, clears session on 401, and preserves session on 5xx/network error', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'refresh-tok');

    let resolveFirst!: (u: AuthUser) => void;
    let resolveSecond!: (u: AuthUser) => void;
    let callCount = 0;

    const fetchCurrentUser = vi.fn(async (): Promise<AuthUser> => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<AuthUser>((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (callCount === 2) {
        return new Promise<AuthUser>((resolve) => {
          resolveSecond = resolve;
        });
      }
      if (callCount === 3) {
        throw new ApiError('Service Unavailable', 503, 50300, 'req-503');
      }
      throw new ApiAuthError('Session expired', 40100, 'req-401');
    });

    function RefreshProbe() {
      const { user: activeUser, refreshUser, isAuthenticated } = useAuth();
      const [lastErr, setLastErr] = useState<string>('');
      return (
        <div>
          <span data-testid="probe-dept">{activeUser?.deptName ?? 'NONE'}</span>
          <span data-testid="probe-auth">{String(isAuthenticated)}</span>
          <span data-testid="probe-err">{lastErr}</span>
          <button
            type="button"
            onClick={() => {
              void refreshUser().catch((err: unknown) => {
                setLastErr(err instanceof Error ? err.message : 'failed');
              });
            }}
          >
            Trigger Refresh
          </button>
        </div>
      );
    }

    const probeModule: ModuleDefinition = {
      ...shellTestModule,
      routes: [{ path: '/probe', element: <RefreshProbe /> }],
    };

    render(
      <AppProviders
        initialSession={{
          token: 'refresh-tok',
          user: { id: '1', username: 'admin', deptName: '旧部门', permissions: [], isSuperAdmin: true, menus: [] },
        }}
        fetchCurrentUser={fetchCurrentUser}
      >
        <MemoryRouter initialEntries={['/probe']}>
          <AppRoutes registry={createModuleRegistry([probeModule])} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByTestId('probe-dept')).toHaveTextContent('旧部门');

    // 连续触发 R1、R2：R2 先返回「最新部门」，R1 迟到返回「过时部门」不得覆盖 R2
    const triggerBtn = screen.getByRole('button', { name: 'Trigger Refresh' });
    await user.click(triggerBtn);
    await user.click(triggerBtn);

    resolveSecond({ id: '1', username: 'admin', deptName: '最新部门', permissions: [], isSuperAdmin: true, menus: [] });
    await waitFor(() => {
      expect(screen.getByTestId('probe-dept')).toHaveTextContent('最新部门');
    });

    resolveFirst({ id: '1', username: 'admin', deptName: '过时部门', permissions: [], isSuperAdmin: true, menus: [] });
    await waitFor(() => {
      expect(screen.getByTestId('probe-dept')).toHaveTextContent('最新部门');
    });

    // 第 3 次刷新遇 503：保留当前已认证状态与本地令牌，仅向上抛错
    await user.click(triggerBtn);
    await waitFor(() => {
      expect(screen.getByTestId('probe-err')).toHaveTextContent('Service Unavailable');
    });
    expect(screen.getByTestId('probe-auth')).toHaveTextContent('true');
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('refresh-tok');

    // 第 4 次刷新遇 401：自动清理本地令牌并跳回 /login
    await user.click(triggerBtn);
    expect(await screen.findByText('Login View')).toBeInTheDocument();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('ignores stale 401 from an older concurrent refreshUser() R1 after newer R2 already succeeded', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'fresh-tok');

    let rejectFirst!: (err: unknown) => void;
    let resolveSecond!: (u: AuthUser) => void;
    let callCount = 0;

    const fetchCurrentUser = vi.fn(async (): Promise<AuthUser> => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<AuthUser>((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return new Promise<AuthUser>((resolve) => {
        resolveSecond = resolve;
      });
    });

    function Stale401Probe() {
      const { user: activeUser, refreshUser, isAuthenticated } = useAuth();
      const [caughtCount, setCaughtCount] = useState(0);
      return (
        <div>
          <span data-testid="stale401-dept">{activeUser?.deptName ?? 'NONE'}</span>
          <span data-testid="stale401-auth">{String(isAuthenticated)}</span>
          <span data-testid="stale401-caught">{String(caughtCount)}</span>
          <button
            type="button"
            onClick={() => {
              void refreshUser().catch(() => {
                setCaughtCount((prev) => prev + 1);
              });
            }}
          >
            Refresh Now
          </button>
        </div>
      );
    }

    const probeModule: ModuleDefinition = {
      ...shellTestModule,
      routes: [{ path: '/stale401', element: <Stale401Probe /> }],
    };

    render(
      <AppProviders
        initialSession={{
          token: 'fresh-tok',
          user: { id: '1', username: 'admin', deptName: '旧部门', permissions: [], isSuperAdmin: true, menus: [] },
        }}
        fetchCurrentUser={fetchCurrentUser}
      >
        <MemoryRouter initialEntries={['/stale401']}>
          <AppRoutes registry={createModuleRegistry([probeModule])} />
        </MemoryRouter>
      </AppProviders>
    );

    const btn = await screen.findByRole('button', { name: 'Refresh Now' });
    await user.click(btn); // R1 (seq=1)
    await user.click(btn); // R2 (seq=2)

    // R2 先返回成功
    resolveSecond({ id: '1', username: 'admin', deptName: '最新部门', permissions: [], isSuperAdmin: true, menus: [] });
    await waitFor(() => {
      expect(screen.getByTestId('stale401-dept')).toHaveTextContent('最新部门');
    });

    // R1 迟到返回 401：绝不可清除当前有效会话或跳去登录页
    rejectFirst(new ApiAuthError('Stale 401 from R1', 40100, 'req-stale-401'));
    await waitFor(() => {
      expect(screen.getByTestId('stale401-caught')).toHaveTextContent('1');
    });

    expect(screen.getByTestId('stale401-auth')).toHaveTextContent('true');
    expect(screen.getByTestId('stale401-dept')).toHaveTextContent('最新部门');
    expect(screen.queryByText('Login View')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('fresh-tok');
  });
});

