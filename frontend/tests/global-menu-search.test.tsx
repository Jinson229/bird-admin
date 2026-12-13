import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { useAuth, type AuthMenuNode, type AuthUser } from '@/common/auth/AuthProvider';
import { createModuleRegistry } from '@/common/module/registry';
import type { AppRouteDefinition, MenuItemDefinition, ModuleDefinition } from '@/common/module/types';
import { useSubmitLock } from '@/common/navigation/TabsProvider';
import { hasOpenExternalModalDialog } from '@/common/search/GlobalSearchDialog';
import {
  buildMenuSearchItems,
  canAccessRegisteredMenuPath,
  filterMenuSearchItems,
} from '@/common/search/menuSearch';

const sampleRoutes: readonly AppRouteDefinition[] = [
  { path: '/system/users', title: '管理员管理', icon: 'Users', permission: 'system:user:list', element: null },
  { path: '/system/roles', title: '角色管理', icon: 'Shield', permission: 'system:role:list', element: null },
  { path: '/ops/login-logs', title: '登录日志', icon: 'KeyRound', permission: 'ops:login-log:list', element: null },
  { path: '/ops/operation-logs', title: '操作日志', icon: 'ClipboardList', permission: 'ops:operation-log:list', element: null },
];

const sampleStaticMenus: readonly MenuItemDefinition[] = [
  { key: 'u', label: '管理员管理', path: '/system/users', permission: 'system:user:list', order: 10 },
  { key: 'r', label: '角色管理', path: '/system/roles', permission: 'system:role:list', order: 20 },
];

const sampleDynamicMenus: readonly AuthMenuNode[] = [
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
        title: '管理员管理',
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
        // 故意模拟后端下发 permission_code=null 但前端路由要求 system:role:list 的边界场景
        permissionCode: null,
        sort: 20,
        children: [],
      },
      {
        id: '4',
        code: 'system.unregistered',
        type: 2,
        title: '未注册页面',
        icon: 'FileText',
        routePath: '/system/not-registered',
        permissionCode: null,
        sort: 30,
        children: [],
      },
      {
        id: '5',
        code: 'system.evil',
        type: 2,
        title: '非法外链',
        icon: 'Lock',
        routePath: '//evil.example.com/x',
        permissionCode: null,
        sort: 40,
        children: [],
      },
      {
        id: '6',
        code: 'system.backslash',
        type: 2,
        title: '反斜杠路径',
        icon: 'Lock',
        routePath: '/\\evil.example.com',
        permissionCode: null,
        sort: 45,
        children: [],
      },
    ],
  },
  {
    id: '20',
    code: 'ops',
    type: 1,
    title: '运维管理',
    icon: 'Activity',
    routePath: null,
    permissionCode: null,
    sort: 20,
    children: [
      {
        id: '21',
        code: 'ops.login_logs',
        type: 2,
        title: '登录日志',
        icon: 'KeyRound',
        routePath: '/ops/login-logs',
        permissionCode: 'ops:login-log:list',
        sort: 10,
        children: [],
      },
      {
        id: '22',
        code: 'ops.operation_logs',
        type: 2,
        title: '操作日志',
        icon: 'ClipboardList',
        routePath: '/ops/operation-logs',
        permissionCode: 'ops:operation-log:list',
        sort: 20,
        children: [],
      },
    ],
  },
];

describe('menuSearch pure indexing & filtering (Tasks 1.1 & 1.2)', () => {
  it('filters unregistered routes, unsafe paths, and dynamic menus lacking frontend route permission even when menu permission_code is null', () => {
    const perms = new Set(['system:user:list', 'ops:login-log:list', 'ops:operation-log:list']);
    const hasPermission = (code?: string) => !code || perms.has(code);

    const items = buildMenuSearchItems({
      userMenus: sampleDynamicMenus,
      staticMenus: sampleStaticMenus,
      routes: sampleRoutes,
      hasPermission,
    });

    // 仅含：控制台 + 管理员管理 + 登录日志 + 操作日志；
    // 排除：角色管理（后端 permissionCode=null 但前端路由需 system:role:list）、未注册页、// 与 /\ 路径、纯目录节点
    expect(items.map((item) => item.path)).toEqual([
      '/',
      '/system/users',
      '/ops/login-logs',
      '/ops/operation-logs',
    ]);
    expect(items[1]?.breadcrumb).toBe('系统管理 / 管理员管理');
    expect(items[2]?.breadcrumb).toBe('运维管理 / 登录日志');

    // 二次权限校验函数同样拒绝无权与未注册路径
    expect(
      canAccessRegisteredMenuPath({ path: '/system/roles', routes: sampleRoutes, hasPermission })
    ).toBe(false);
    expect(
      canAccessRegisteredMenuPath({ path: '/system/not-registered', routes: sampleRoutes, hasPermission })
    ).toBe(false);
    expect(
      canAccessRegisteredMenuPath({ path: '/system/users', routes: sampleRoutes, hasPermission })
    ).toBe(true);
  });

  it('strictly keeps only Dashboard when user.menus is explicitly empty [] without falling back to staticMenus', () => {
    const items = buildMenuSearchItems({
      userMenus: [],
      staticMenus: sampleStaticMenus,
      routes: sampleRoutes,
      hasPermission: () => true,
    });
    expect(items.map((item) => item.path)).toEqual(['/']);
    expect(items[0]?.title).toBe('控制台');
  });

  it('supports title, ancestor directory, route path, multi-token intersection, case-insensitivity, and preserves order on empty query', () => {
    const items = buildMenuSearchItems({
      userMenus: sampleDynamicMenus,
      staticMenus: sampleStaticMenus,
      routes: sampleRoutes,
      hasPermission: () => true,
    });

    // 1. 空查询保持原顺序
    expect(filterMenuSearchItems(items, '   ').map((i) => i.path)).toEqual([
      '/',
      '/system/users',
      '/system/roles',
      '/ops/login-logs',
      '/ops/operation-logs',
    ]);

    // 2. 按标题搜索
    expect(filterMenuSearchItems(items, '管理员').map((i) => i.path)).toEqual(['/system/users']);

    // 3. 按祖先目录名搜索（目录本身不成项，下属全部有权页面均命中）
    expect(filterMenuSearchItems(items, '运维').map((i) => i.path)).toEqual([
      '/ops/login-logs',
      '/ops/operation-logs',
    ]);

    // 4. 按路由路径搜索（users 仅命中管理员页，不命中系统管理下其他页面）
    expect(filterMenuSearchItems(items, 'USERS').map((i) => i.path)).toEqual(['/system/users']);

    // 5. 多词空白分隔交集匹配
    expect(filterMenuSearchItems(items, 'ops login').map((i) => i.path)).toEqual([
      '/ops/login-logs',
    ]);
    expect(filterMenuSearchItems(items, '运维 操作').map((i) => i.path)).toEqual([
      '/ops/operation-logs',
    ]);
    expect(filterMenuSearchItems(items, '运维 角色')).toEqual([]);
  });
});

function makeAuthUser(overrides: Partial<AuthUser> = {}): AuthUser {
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
            title: '管理员管理',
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
        id: '20',
        code: 'ops',
        type: 1,
        title: '运维管理',
        icon: 'Activity',
        routePath: null,
        permissionCode: null,
        sort: 20,
        children: [
          {
            id: '21',
            code: 'ops.login_logs',
            type: 2,
            title: '登录日志',
            icon: 'KeyRound',
            routePath: '/ops/login-logs',
            permissionCode: 'ops:login-log:list',
            sort: 10,
            children: [],
          },
          {
            id: '22',
            code: 'ops.operation_logs',
            type: 2,
            title: '操作日志',
            icon: 'ClipboardList',
            routePath: '/ops/operation-logs',
            permissionCode: 'ops:operation-log:list',
            sort: 20,
            children: [],
          },
        ],
      },
    ],
    dataScope: { all: true, deptIds: [], selfOnly: false },
    ...overrides,
  };
}

function makeInteractiveDemoModule(): ModuleDefinition {
  function DemoUsersPage() {
    const [locked, setLocked] = useState(false);
    const { refreshUser, setSession } = useAuth();
    useSubmitLock(locked, 'search-lock-test');
    return (
      <div>
        <h1>DemoUsersPage</h1>
        <button type="button" onClick={() => setLocked((v) => !v)}>
          {locked ? '解除提交锁' : '开启提交锁'}
        </button>
        <button type="button" onClick={() => void refreshUser()}>
          触发刷新菜单
        </button>
        <button
          type="button"
          onClick={() => setSession('tok-b', makeAuthUser({ id: '2', username: 'user_b' }))}
        >
          切号B
        </button>
      </div>
    );
  }

  return {
    name: 'search-demo',
    publicRoutes: [
      { path: '/login', title: '登录', element: <h1>DemoLoginPage</h1>, requireAuth: false },
    ],
    routes: [
      {
        path: '/system/users',
        title: '管理员管理',
        icon: 'Users',
        permission: 'system:user:list',
        element: <DemoUsersPage />,
      },
      {
        path: '/system/roles',
        title: '角色管理',
        icon: 'Shield',
        permission: 'system:role:list',
        element: <h1>DemoRolesPage</h1>,
      },
      {
        path: '/ops/login-logs',
        title: '登录日志',
        icon: 'KeyRound',
        permission: 'ops:login-log:list',
        element: <h1>DemoLoginLogsPage</h1>,
      },
      {
        path: '/ops/operation-logs',
        title: '操作日志',
        icon: 'ClipboardList',
        permission: 'ops:operation-log:list',
        element: <h1>DemoOperationLogsPage</h1>,
      },
    ],
    menus: [
      { key: 'u', label: '管理员管理', path: '/system/users', permission: 'system:user:list', order: 1 },
      { key: 'r', label: '角色管理', path: '/system/roles', permission: 'system:role:list', order: 2 },
      { key: 'll', label: '登录日志', path: '/ops/login-logs', permission: 'ops:login-log:list', order: 3 },
      { key: 'ol', label: '操作日志', path: '/ops/operation-logs', permission: 'ops:operation-log:list', order: 4 },
    ],
    permissions: [
      'system:user:list',
      'system:role:list',
      'ops:login-log:list',
      'ops:operation-log:list',
    ],
  };
}

describe('GlobalSearchDialog & AdminLayout end-to-end integration (Task 3.1)', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    document.title = 'bird-admin';
    vi.restoreAllMocks();
  });

  it('does not open on public /login page, ignores closed residual dialogs, and blocks Ctrl+K when an open external modal dialog exists', async () => {
    const registry = createModuleRegistry([makeInteractiveDemoModule()]);

    // 1. 公开 /login 页按 Ctrl+K 不唤出
    render(
      <AppProviders queryClient={new QueryClient()} disableAutoHydrate>
        <MemoryRouter initialEntries={['/login']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('combobox', { name: '搜索菜单输入框' })).not.toBeInTheDocument();
    cleanup();

    // 2. 外部模态冲突检测：已关闭残留节点与 display:none 不可见节点不阻塞，实际打开态节点阻塞
    const residual = document.createElement('div');
    residual.setAttribute('role', 'dialog');
    residual.setAttribute('data-closed', '');
    document.body.appendChild(residual);

    const hiddenCssModal = document.createElement('div');
    hiddenCssModal.setAttribute('role', 'dialog');
    hiddenCssModal.style.display = 'none';
    document.body.appendChild(hiddenCssModal);

    // 隐藏父容器（hidden 属性与 display:none）内的残留子弹窗同样不得阻塞 Ctrl+K（W1 回归）
    const hiddenParentWrapper = document.createElement('div');
    hiddenParentWrapper.setAttribute('hidden', '');
    const nestedHiddenDialog = document.createElement('div');
    nestedHiddenDialog.setAttribute('role', 'dialog');
    hiddenParentWrapper.appendChild(nestedHiddenDialog);
    document.body.appendChild(hiddenParentWrapper);

    const displayNoneParentWrapper = document.createElement('div');
    displayNoneParentWrapper.style.display = 'none';
    const nestedDisplayNoneDialog = document.createElement('div');
    nestedDisplayNoneDialog.setAttribute('role', 'dialog');
    displayNoneParentWrapper.appendChild(nestedDisplayNoneDialog);
    document.body.appendChild(displayNoneParentWrapper);

    expect(hasOpenExternalModalDialog()).toBe(false);

    const activeModal = document.createElement('div');
    activeModal.setAttribute('role', 'dialog');
    activeModal.setAttribute('data-open', '');
    document.body.appendChild(activeModal);
    expect(hasOpenExternalModalDialog()).toBe(true);

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 't1', user: makeAuthUser() }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();

    // 有打开态业务弹窗时 Ctrl+K 不叠加唤出
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('combobox', { name: '搜索菜单输入框' })).not.toBeInTheDocument();

    // 移除打开态弹窗（仅留 data-closed 与 display:none 残留节点）后 Ctrl+K 正常唤出
    activeModal.remove();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const openedInput = await screen.findByRole('combobox', { name: '搜索菜单输入框' });

    // 输入关键词后再按 Ctrl+K 关闭，重新打开时输入草稿必须已彻底清空（W1 回归）
    fireEvent.change(openedInput, { target: { value: '日志' } });
    expect(openedInput).toHaveValue('日志');
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: '搜索菜单输入框' })).not.toBeInTheDocument()
    );
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('combobox', { name: '搜索菜单输入框' })).toHaveValue('');

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: '搜索菜单输入框' })).not.toBeInTheDocument()
    );
    residual.remove();
    hiddenCssModal.remove();
    hiddenParentWrapper.remove();
    displayNoneParentWrapper.remove();
  });

  it('supports keyboard Arrow/Home/End/Enter/Esc navigation, IME composing protection, empty status ARIA, focus restore, and submit-lock blocking', async () => {
    const registry = createModuleRegistry([makeInteractiveDemoModule()]);
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 't1', user: makeAuthUser() }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();

    // 1. 点击顶栏触发按钮唤出 -> 按 Esc 关闭并恢复焦点到触发按钮
    const triggerBtn = screen.getByRole('button', { name: '搜索菜单' });
    triggerBtn.focus();
    fireEvent.click(triggerBtn);
    const input = await screen.findByRole('combobox', { name: '搜索菜单输入框' });
    expect(screen.getAllByRole('option')).toHaveLength(5);

    // 验证视口高度与独立滚动区结构
    const dialogContent = document.querySelector('[data-slot="global-search-dialog"]');
    const resultsContainer = document.querySelector('[data-slot="global-search-results"]');
    expect(dialogContent?.className).toContain('max-h-[min(75vh,560px)]');
    expect(resultsContainer?.className).toContain('overflow-y-auto');

    // 2. IME 组合态（keyCode === 229）下按 ArrowDown/End/Enter 全部跳过，不改高亮也不跳转
    const initialActiveDesc = input.getAttribute('aria-activedescendant');
    fireEvent.keyDown(input, { key: 'ArrowDown', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'End', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(input.getAttribute('aria-activedescendant')).toBe(initialActiveDesc);
    expect(screen.getByText('DemoUsersPage')).toBeInTheDocument();

    // 3. 无匹配结果：role="status" 空态且无 aria-activedescendant
    fireEvent.change(input, { target: { value: '不存在的菜单xyz' } });
    expect(screen.getByRole('status')).toHaveTextContent('未找到匹配的菜单');
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('combobox', { name: '搜索菜单输入框' })).toBeInTheDocument();

    // 4. 按 Esc 关闭面板并恢复焦点
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: '搜索菜单输入框' })).not.toBeInTheDocument()
    );
    expect(document.activeElement).toBe(triggerBtn);

    // 5. 开启提交锁 -> Cmd+K 唤出并选中「登录日志」回车 -> 被提交锁拦截停留在 DemoUsersPage 且面板不静默关闭
    fireEvent.click(screen.getByRole('button', { name: '开启提交锁' }));
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const lockedInput = await screen.findByRole('combobox', { name: '搜索菜单输入框' });
    fireEvent.change(lockedInput, { target: { value: '登录日志' } });
    fireEvent.keyDown(lockedInput, { key: 'Enter' });
    expect(screen.getByText('DemoUsersPage')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '搜索菜单输入框' })).toBeInTheDocument();

    // 关闭搜索面板、解除提交锁 -> 再用 Ctrl+K + End + Enter 跳至末项「操作日志」并同步多标签与纯标题
    fireEvent.keyDown(lockedInput, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '解除提交锁' }));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const freeInput = await screen.findByRole('combobox', { name: '搜索菜单输入框' });
    fireEvent.keyDown(freeInput, { key: 'End' });
    fireEvent.keyDown(freeInput, { key: 'Enter' });

    expect(await screen.findByText('DemoOperationLogsPage')).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('操作日志'));
    const tablist = screen.getByRole('tablist', { name: '已打开页面标签' });
    expect(within(tablist).getByRole('tab', { name: '操作日志' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    // 6. W1 回归：经历一次成功导航关闭后，再由 Ctrl+K 唤出并按 Esc 取消，焦点仍须恢复至唤出前元素
    const searchBtnAfterNav = screen.getByRole('button', { name: '搜索菜单' });
    searchBtnAfterNav.focus();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const reopenedInput = await screen.findByRole('combobox', { name: '搜索菜单输入框' });
    fireEvent.keyDown(reopenedInput, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: '搜索菜单输入框' })).not.toBeInTheDocument()
    );
    expect(document.activeElement).toBe(searchBtnAfterNav);
  });

  it('rebuilds candidates while dialog stays open, closes automatically on account switch, and renders large menu lists cleanly', async () => {
    const registry = createModuleRegistry([makeInteractiveDemoModule()]);
    let triggerRefresh!: () => void;
    let triggerSwitchAccount!: () => void;

    function LiveControlBridge() {
      const { refreshUser, setSession } = useAuth();
      triggerRefresh = () => {
        void refreshUser();
      };
      triggerSwitchAccount = () => {
        setSession('tok-b', makeAuthUser({ id: '2', username: 'user_b' }));
      };
      return null;
    }

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok-a', user: makeAuthUser({ isSuperAdmin: false }) }}
        fetchCurrentUser={() =>
          Promise.resolve(
            makeAuthUser({
              isSuperAdmin: false,
              permissions: ['system:user:list'],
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
                      title: '改名后用户页',
                      icon: 'Users',
                      routePath: '/system/users',
                      permissionCode: 'system:user:list',
                      sort: 10,
                      children: [],
                    },
                  ],
                },
              ],
            })
          )
        }
      >
        <LiveControlBridge />
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('DemoUsersPage')).toBeInTheDocument();

    // 1. 先打开搜索面板并把高亮移到末项（操作日志），保持打开状态下触发菜单刷新与撤权
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByRole('combobox', { name: '搜索菜单输入框' });
    fireEvent.keyDown(input, { key: 'End' });
    expect(input.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: /操作日志/ }).id
    );

    triggerRefresh();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    const options = screen.getAllByRole('option');
    expect(options[1]).toHaveTextContent('改名后用户页');
    expect(screen.queryByRole('option', { name: /登录日志/ })).not.toBeInTheDocument();
    // 原高亮末项被撤销移除后，高亮索引安全夹紧回首项不越界
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);

    // 2. 面板保持打开态输入关键词，此时直接切换账号 B -> 面板自动关闭且重开时草稿清空（W3 回归）
    fireEvent.change(input, { target: { value: '临时词' } });
    expect(input).toHaveValue('临时词');
    triggerSwitchAccount();
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: '搜索菜单输入框' })).not.toBeInTheDocument()
    );
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('combobox', { name: '搜索菜单输入框' })).toHaveValue('');
    cleanup();

    // 3. 大量菜单（30+ 项）渲染与独立滚动结构 + End 跳末项验证（W3 回归）
    const largeRoutes: AppRouteDefinition[] = [];
    const largeDynamicChildren: AuthMenuNode[] = [];
    for (let i = 1; i <= 32; i += 1) {
      const path = `/bulk/page-${String(i)}`;
      largeRoutes.push({
        path,
        title: `批量页面 ${String(i)}`,
        icon: 'FileText',
        element: <h1>BulkPage{i}</h1>,
      });
      largeDynamicChildren.push({
        id: String(100 + i),
        code: `bulk.page_${String(i)}`,
        type: 2,
        title: `批量页面 ${String(i)}`,
        icon: 'FileText',
        routePath: path,
        permissionCode: null,
        sort: i,
        children: [],
      });
    }
    const bulkRegistry = createModuleRegistry([
      {
        name: 'bulk-demo',
        publicRoutes: [],
        routes: largeRoutes,
        menus: [],
        permissions: [],
      },
    ]);
    const bulkUser = makeAuthUser({
      menus: [
        {
          id: '99',
          code: 'bulk',
          type: 1,
          title: '批量业务目录',
          icon: 'LayoutDashboard',
          routePath: null,
          permissionCode: null,
          sort: 1,
          children: largeDynamicChildren,
        },
      ],
    });

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok-bulk', user: bulkUser }}
      >
        <MemoryRouter initialEntries={['/']}>
          <AppRoutes registry={bulkRegistry} />
        </MemoryRouter>
      </AppProviders>
    );

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const bulkInput = await screen.findByRole('combobox', { name: '搜索菜单输入框' });
    const bulkOptions = screen.getAllByRole('option');
    expect(bulkOptions).toHaveLength(33); // 控制台 + 32 个批量页面
    fireEvent.keyDown(bulkInput, { key: 'End' });
    expect(bulkInput.getAttribute('aria-activedescendant')).toBe(bulkOptions[32]?.id);
    fireEvent.keyDown(bulkInput, { key: 'Enter' });
    expect(await screen.findByText('BulkPage32')).toBeInTheDocument();
  });
});
