import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { useAuth, type AuthMenuNode, type AuthUser } from '@/common/auth/AuthProvider';
import { createModuleRegistry } from '@/common/module/registry';
import type { ModuleDefinition } from '@/common/module/types';
import {
  useSubmitLock,
  useTabPageState,
  useTabsOptional,
} from '@/common/navigation/TabsProvider';
import { appModules } from '@/modules';

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: '1',
    username: 'admin',
    nickname: '管理员',
    email: null,
    phone: null,
    deptId: null,
    deptName: null,
    isSuperAdmin: true,
    permissions: [
      'system:user:list',
      'system:role:list',
      'ops:login-log:list',
      'ops:operation-log:list',
    ],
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
            code: 'system.users',
            type: 2,
            title: '动态管理员页',
            icon: 'Users',
            routePath: '/system/users',
            permissionCode: 'system:user:list',
            sort: 10,
            children: [],
          },
          {
            id: '3',
            code: 'system.roles',
            type: 2,
            title: '角色管理',
            icon: 'Shield',
            routePath: '/system/roles',
            permissionCode: 'system:role:list',
            sort: 20,
            children: [],
          },
        ],
      },
      {
        id: '10',
        code: 'ops',
        type: 1,
        title: '运维管理',
        icon: 'Activity',
        routePath: null,
        permissionCode: null,
        sort: 20,
        children: [
          {
            id: '11',
            code: 'ops.login_logs',
            type: 2,
            title: '登录日志',
            icon: 'KeyRound',
            routePath: '/ops/login-logs',
            permissionCode: 'ops:login-log:list',
            sort: 10,
            children: [],
          },
        ],
      },
    ],
    dataScope: { all: true, deptIds: [], selfOnly: false },
    ...overrides,
  };
}

function makeStubModule(
  onLateCallbackCapture?: (triggerLateWrite: () => void) => void
): ModuleDefinition {
  function DemoUsersPage() {
    const [state, setState] = useTabPageState('/system/users', () => ({ draft: '', locked: false }));
    const [locked, setLocked] = useState(false);
    useSubmitLock(locked, 'demo-users-submit');

    useEffect(() => {
      if (onLateCallbackCapture) {
        onLateCallbackCapture(() => {
          setState((prev) => ({ ...prev, draft: 'STALE_GHOST_WRITE' }));
        });
      }
    }, [setState]);

    return (
      <div>
        <h1>DemoUsersPage</h1>
        <input
          aria-label="demo-draft"
          value={state.draft}
          onChange={(e) => setState((prev) => ({ ...prev, draft: e.target.value }))}
        />
        <button type="button" onClick={() => setLocked((v) => !v)}>
          {locked ? '解锁提交' : '锁定提交'}
        </button>
      </div>
    );
  }

  function DemoRolesPage() {
    const { setSession, refreshUser, logout } = useAuth();
    const navigate = useNavigate();
    return (
      <div>
        <h1>DemoRolesPage</h1>
        <button
          type="button"
          onClick={() =>
            setSession('token-b', makeUser({ id: '2', username: 'user_b', nickname: '账号B' }))
          }
        >
          切换账号B
        </button>
        <button type="button" onClick={() => void refreshUser()}>
          刷新菜单与权限
        </button>
        <button type="button" onClick={() => void logout()}>
          模拟退出
        </button>
        <button type="button" onClick={() => void navigate('/system/users?page=2#top')}>
          跳用户带参数
        </button>
      </div>
    );
  }

  function DemoLoginLogsPage() {
    const tabsCtx = useTabsOptional();
    return (
      <div>
        <h1>DemoLoginLogsPage</h1>
        <span data-testid="tabs-count">{tabsCtx?.tabs.length ?? 0}</span>
      </div>
    );
  }

  function DemoLoginPage() {
    return <h1>DemoLoginPage</h1>;
  }

  return {
    name: 'demo',
    publicRoutes: [{ path: '/login', title: '登录', element: <DemoLoginPage />, requireAuth: false }],
    routes: [
      {
        path: '/system/users',
        title: '管理员管理',
        permission: 'system:user:list',
        element: <DemoUsersPage />,
      },
      {
        path: '/system/roles',
        title: '角色管理',
        permission: 'system:role:list',
        element: <DemoRolesPage />,
      },
      {
        path: '/ops/login-logs',
        title: '登录日志',
        permission: 'ops:login-log:list',
        element: <DemoLoginLogsPage />,
      },
    ],
    menus: [
      { key: 'u', label: '管理员管理', path: '/system/users', permission: 'system:user:list', order: 1 },
      { key: 'r', label: '角色管理', path: '/system/roles', permission: 'system:role:list', order: 2 },
      { key: 'l', label: '登录日志', path: '/ops/login-logs', permission: 'ops:login-log:list', order: 3 },
    ],
    permissions: ['system:user:list', 'system:role:list', 'ops:login-log:list'],
  };
}

describe('Group 1 & 2: pure page titles, multi-tab lifecycle, auth boundaries & unified submit lock', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    document.title = 'bird-admin';
    vi.restoreAllMocks();
  });

  it('registers explicit pure page titles for all real system and ops routes via appModules', () => {
    const registry = createModuleRegistry(appModules);
    for (const route of [...registry.routes, ...registry.publicRoutes]) {
      expect(route.title).toBeTruthy();
      expect(route.title).not.toContain('bird-admin');
    }
  });

  it('syncs pure document.title without brand suffix for dynamic menu, fallback, menus: [], login, dashboard, 403 and 404', async () => {
    const registry = createModuleRegistry([makeStubModule()]);

    // 1. 公开登录页 -> 「登录」
    render(
      <AppProviders queryClient={new QueryClient()} disableAutoHydrate>
        <MemoryRouter initialEntries={['/login']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await waitFor(() => expect(document.title).toBe('登录'));
    cleanup();

    // 2. 动态菜单优先（「动态管理员页」），不拼接 - bird-admin；无菜单匹配 menus: [] 回退注册标题「管理员管理」
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 't1', user: makeUser() }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await waitFor(() => expect(document.title).toBe('动态管理员页'));
    // 刷新仅打开当前地址一个标签，不自动追加「控制台」
    const tablist = screen.getByRole('tablist', { name: '已打开页面标签' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(1);
    expect(within(tablist).getByRole('tab', { name: '动态管理员页' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    cleanup();

    // 3. menus: [] 回退已注册标题「管理员管理」，侧边栏仍仅显示「控制台」不回退静态菜单
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 't1', user: makeUser({ menus: [] }) }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await waitFor(() => expect(document.title).toBe('管理员管理'));
    const mainNav = screen.getByRole('list', { name: '主导航' });
    expect(within(mainNav).getByRole('link', { name: '控制台' })).toBeInTheDocument();
    expect(within(mainNav).queryByRole('link', { name: '角色管理' })).not.toBeInTheDocument();
    cleanup();

    // 4. 控制台、404 与 403 纯标题且 404/403 不创建可用标签
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{
          token: 't1',
          user: makeUser({ isSuperAdmin: false, permissions: ['system:user:list'] }),
        }}
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await waitFor(() => expect(document.title).toBe('无权访问'));
    expect(screen.queryByRole('tablist', { name: '已打开页面标签' })).not.toBeInTheDocument();
    cleanup();

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 't1', user: makeUser() }}
      >
        <MemoryRouter initialEntries={['/no-such-route']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await waitFor(() => expect(document.title).toBe('页面不存在'));
    expect(screen.queryByRole('tablist', { name: '已打开页面标签' })).not.toBeInTheDocument();
  });

  it('deduplicates tabs across query/hash, supports close active/other/all & keyboard arrows, blocks tab + sidebar nav under submit lock, and isolates stale callbacks after close or account switch', async () => {
    const staleHolder: { trigger: (() => void) | null } = { trigger: null };
    let refreshedMenus: AuthMenuNode[] = [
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
            code: 'system.users',
            type: 2,
            title: '改名后管理员页',
            icon: 'Users',
            routePath: '/system/users',
            permissionCode: 'system:user:list',
            sort: 10,
            children: [],
          },
          {
            id: '3',
            code: 'system.roles',
            type: 2,
            title: '角色管理',
            icon: 'Shield',
            routePath: '/system/roles',
            permissionCode: 'system:role:list',
            sort: 20,
            children: [],
          },
        ],
      },
    ];
    let refreshedPerms = ['system:user:list', 'system:role:list'];

    const registry = createModuleRegistry([
      makeStubModule((cb) => {
        staleHolder.trigger = cb;
      }),
    ]);

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'token-a', user: makeUser({ isSuperAdmin: false }) }}
        fetchCurrentUser={() =>
          Promise.resolve(
            makeUser({
              isSuperAdmin: false,
              permissions: refreshedPerms,
              menus: refreshedMenus,
            })
          )
        }
        performLogout={() => Promise.resolve()}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();
    // 修改草稿
    fireEvent.change(screen.getByLabelText('demo-draft'), { target: { value: 'alice-draft' } });

    // 锁定提交 -> 点击标签或侧边栏导航必须全部被拦截，停留在 DemoUsersPage
    fireEvent.click(screen.getByRole('button', { name: '锁定提交' }));
    const mainNav = screen.getByRole('list', { name: '主导航' });
    fireEvent.click(within(mainNav).getByRole('link', { name: '角色管理' }));
    expect(screen.getByText('DemoUsersPage')).toBeInTheDocument();

    // 关闭当前被锁定标签亦被拦截
    fireEvent.click(screen.getByRole('button', { name: '关闭 动态管理员页' }));
    expect(screen.getByText('DemoUsersPage')).toBeInTheDocument();

    // 解锁提交 -> 侧边栏可正常切换至「角色管理」与「登录日志」
    fireEvent.click(screen.getByRole('button', { name: '解锁提交' }));
    fireEvent.click(within(mainNav).getByRole('link', { name: '角色管理' }));
    expect(await screen.findByText('DemoRolesPage')).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('角色管理'));

    // 从角色页带 query/hash 跳回 /system/users -> 去重不新增标签且草稿完好恢复
    fireEvent.click(screen.getByRole('button', { name: '跳用户带参数' }));
    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();
    expect(screen.getByLabelText('demo-draft')).toHaveValue('alice-draft');
    const tablist = screen.getByRole('tablist', { name: '已打开页面标签' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(2);

    // 键盘方向键切换焦点（Base UI Tabs CompositeRoot 通过微任务移动焦点）
    const firstTab = within(tablist).getByRole('tab', { name: '动态管理员页' });
    await userEvent.setup().click(firstTab);
    fireEvent.keyDown(firstTab, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(tablist).getByRole('tab', { name: '角色管理' }))
    );

    // 切换到角色页，点击刷新菜单与权限：标签标题实时更新且失去权限的登录日志被移除
    fireEvent.click(within(tablist).getByRole('tab', { name: '角色管理' }));
    expect(await screen.findByText('DemoRolesPage')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新菜单与权限' }));
    await waitFor(() => {
      expect(within(tablist).getByRole('tab', { name: '改名后管理员页' })).toBeInTheDocument();
    });

    // 关闭非活动标签「改名后管理员页」，随后触发旧实例迟到回调并重新打开 -> 必须是全新默认空草稿，绝不被旧回调污染
    fireEvent.click(screen.getByRole('button', { name: '关闭 改名后管理员页' }));
    expect(within(tablist).getAllByRole('tab')).toHaveLength(1);
    staleHolder.trigger?.();
    fireEvent.click(within(mainNav).getByRole('link', { name: '改名后管理员页' }));
    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();
    expect(screen.getByLabelText('demo-draft')).toHaveValue('');

    // 关闭全部标签 -> 回到「控制台」并仅剩一个「控制台」标签
    fireEvent.click(screen.getByRole('button', { name: '标签操作' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '关闭全部' }));
    await waitFor(() => expect(document.title).toBe('控制台'));
    expect(within(tablist).getAllByRole('tab')).toHaveLength(1);
    expect(within(tablist).getByRole('tab', { name: '控制台' })).toBeInTheDocument();

    // 再次打开角色页并同实例直接切换账号 B -> 旧账号标签全部清空，仅剩当前页对应的新标签
    fireEvent.click(within(mainNav).getByRole('link', { name: '角色管理' }));
    expect(await screen.findByText('DemoRolesPage')).toBeInTheDocument();
    expect(within(screen.getByRole('tablist', { name: '已打开页面标签' })).getAllByRole('tab')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '切换账号B' }));
    await waitFor(() => {
      const currentTablist = screen.getByRole('tablist', { name: '已打开页面标签' });
      expect(within(currentTablist).getAllByRole('tab')).toHaveLength(1);
      expect(within(currentTablist).getByRole('tab', { name: '角色管理' })).toBeInTheDocument();
    });

    // 权限撤销移除已打开标签
    refreshedPerms = ['system:role:list'];
    refreshedMenus = [];
    fireEvent.click(within(mainNav).getByRole('link', { name: '动态管理员页' }));
    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole('tablist', { name: '已打开页面标签' })).getByRole('tab', {
        name: '角色管理',
      })
    );
    expect(await screen.findByText('DemoRolesPage')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新菜单与权限' }));
    await waitFor(() => {
      const currentTablist = screen.getByRole('tablist', { name: '已打开页面标签' });
      expect(within(currentTablist).getAllByRole('tab')).toHaveLength(1);
      expect(within(currentTablist).queryByRole('tab', { name: '动态管理员页' })).not.toBeInTheDocument();
    });
  });

  it('opens a right-side floating dropdown menu for directory nodes when desktop sidebar is collapsed to icon mode', async () => {
    const registry = createModuleRegistry([makeStubModule()]);
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 't1', user: makeUser() }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();

    // 收起左侧导航栏至 icon 模式
    fireEvent.click(screen.getByRole('button', { name: '切换侧边栏' }));

    // 1. 鼠标移上「系统管理」目录图标 -> 自动悬浮展开子级菜单（含「角色管理」）
    const user = userEvent.setup();
    const sysDirBtn = screen.getByRole('button', { name: '系统管理' });
    await user.hover(sysDirBtn);
    expect(await screen.findByRole('menuitem', { name: '角色管理' })).toBeInTheDocument();

    // 2. 点击「运维管理」目录图标，右侧弹出浮层并可打开子级页面「登录日志」
    fireEvent.click(screen.getByRole('button', { name: '运维管理' }));
    const loginLogMenuItem = await screen.findByRole('menuitem', { name: '登录日志' });
    fireEvent.click(loginLogMenuItem);

    expect(await screen.findByText('DemoLoginLogsPage')).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('登录日志'));
  });
});
