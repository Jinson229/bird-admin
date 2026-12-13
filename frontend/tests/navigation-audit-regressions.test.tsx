import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useEffect, useState } from 'react';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { AUTH_TOKEN_STORAGE_KEY, useAuth, type AuthUser } from '@/common/auth/AuthProvider';
import { ApiError } from '@/common/http/errors';
import { createModuleRegistry } from '@/common/module/registry';
import type { ModuleDefinition } from '@/common/module/types';
import {
  useRestoreTabScroll,
  useSubmitLock,
  useTabPageState,
  useTabsOptional,
} from '@/common/navigation/TabsProvider';
import { appModules } from '@/modules';
import { DeptFormDialog } from '@/modules/system/components/DeptFormDialog';
import { MenuFormDialog } from '@/modules/system/components/MenuFormDialog';

const originalFetch = globalThis.fetch;

function okEnvelope<T>(data: T, requestId = 'req-audit-reg'): Response {
  return new Response(JSON.stringify({ code: 0, msg: 'ok', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
  });
}

function makeSuperUser(): AuthUser {
  return {
    id: '1',
    username: 'admin',
    nickname: '超管',
    email: null,
    phone: null,
    deptId: '1',
    deptName: '总公司',
    isSuperAdmin: true,
    permissions: [
      'system:user:list',
      'system:role:list',
      'system:dept:list',
      'system:menu:list',
      'ops:login-log:list',
      'ops:login-log:view',
      'ops:operation-log:list',
      'ops:operation-log:view',
      'ops:server:view',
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
            sort: 15,
            children: [],
          },
          {
            id: '4',
            code: 'system.depts',
            type: 2,
            title: '部门管理',
            icon: 'Building2',
            routePath: '/system/depts',
            permissionCode: 'system:dept:list',
            sort: 20,
            children: [],
          },
          {
            id: '5',
            code: 'system.menus',
            type: 2,
            title: '菜单管理',
            icon: 'Menu',
            routePath: '/system/menus',
            permissionCode: 'system:menu:list',
            sort: 30,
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
  };
}

describe('Audit W1-W7 regressions: logout cleanup, scroll 0/history/StrictMode, badInput persistence, 5xx hydrate, submit locks & full-page state', () => {
  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    window.localStorage.clear();
    document.title = 'bird-admin';
    vi.restoreAllMocks();
  });

  it('W1: active logout immediately clears tabs/page state/locks and drops late callbacks', async () => {
    const observedTabsOnLogin: { count: number } = { count: -1 };
    const staleWriter: { fn: (() => void) | null } = { fn: null };

    function PageA() {
      const [s, setS] = useTabPageState('/a', () => ({ text: '' }));
      const { logout } = useAuth();
      const navigate = useNavigate();
      useEffect(() => {
        staleWriter.fn = () => setS({ text: 'GHOST' });
      }, [setS]);
      return (
        <div>
          <input aria-label="a-input" value={s.text} onChange={(e) => setS({ text: e.target.value })} />
          <button type="button" onClick={() => void navigate('/b')}>
            去B
          </button>
          <button
            type="button"
            onClick={async () => {
              await logout();
              void navigate('/login', { replace: true });
            }}
          >
            主动退出
          </button>
        </div>
      );
    }

    function PageB() {
      return <h1>PageB</h1>;
    }

    function LoginProbe() {
      const tabsCtx = useTabsOptional();
      observedTabsOnLogin.count = tabsCtx?.tabs.length ?? -1;
      return <div data-testid="login-tabs-count">{tabsCtx?.tabs.length ?? -1}</div>;
    }

    const mod: ModuleDefinition = {
      name: 'w1',
      publicRoutes: [{ path: '/login', title: '登录', element: <LoginProbe />, requireAuth: false }],
      routes: [
        { path: '/a', title: '页面A', element: <PageA /> },
        { path: '/b', title: '页面B', element: <PageB /> },
      ],
      menus: [
        { key: 'a', label: '页面A', path: '/a', order: 1 },
        { key: 'b', label: '页面B', path: '/b', order: 2 },
      ],
      permissions: [],
    };

    const registry = createModuleRegistry([mod]);
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok-a', user: makeSuperUser() }}
        performLogout={() => Promise.resolve()}
      >
        <MemoryRouter initialEntries={['/a']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    fireEvent.change(screen.getByLabelText('a-input'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: '去B' }));
    expect(await screen.findByText('PageB')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '页面A' }));
    expect(await screen.findByLabelText('a-input')).toHaveValue('hello');

    // 主动退出 -> 必须立即清空全部标签，进入登录页后 tabs 数为 0，迟到回调无法复活
    fireEvent.click(screen.getByRole('button', { name: '主动退出' }));
    await waitFor(() => expect(screen.getByTestId('login-tabs-count')).toHaveTextContent('0'));
    expect(observedTabsOnLogin.count).toBe(0);
    staleWriter.fn?.();
    expect(screen.getByTestId('login-tabs-count')).toHaveTextContent('0');
  });

  it('W2 + W3 + W4: resets scroll to 0 on first visit & saved-0 return, saves scroll on native history back, and restores accurately inside React.StrictMode', async () => {
    function ScrollPage({ path, label }: { path: string; label: string }) {
      useRestoreTabScroll(path, true);
      const navigate = useNavigate();
      return (
        <div>
          <h1>{label}</h1>
          <button type="button" onClick={() => void navigate('/b')}>
            编程跳B
          </button>
          <button type="button" onClick={() => void navigate(-1)}>
            原生后退
          </button>
          <button type="button" onClick={() => void navigate(1)}>
            原生前进
          </button>
        </div>
      );
    }

    const mod: ModuleDefinition = {
      name: 'scroll-mod',
      publicRoutes: [],
      routes: [
        { path: '/a', title: '页A', element: <ScrollPage path="/a" label="页A" /> },
        { path: '/b', title: '页B', element: <ScrollPage path="/b" label="页B" /> },
      ],
      menus: [
        { key: 'a', label: '页A', path: '/a', order: 1 },
        { key: 'b', label: '页B', path: '/b', order: 2 },
      ],
      permissions: [],
    };
    const registry = createModuleRegistry([mod]);

    // 包裹真实入口同款 React.StrictMode 验证双挂载取消首帧 rAF 仍准确恢复
    render(
      <StrictMode>
        <AppProviders
          queryClient={new QueryClient()}
          initialSession={{ token: 'tok', user: makeSuperUser() }}
        >
          <MemoryRouter initialEntries={['/a']}>
            <AppRoutes registry={registry} />
          </MemoryRouter>
        </AppProviders>
      </StrictMode>
    );

    const main = document.querySelector('[data-slot="admin-main-scroll"]') as HTMLElement;
    Object.defineProperty(main, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(main, 'clientHeight', { value: 400, configurable: true });

    // W2a: A 滚到 320px 后首次打开 B -> B 必须归零 0，不能继承 320px
    main.scrollTop = 320;
    fireEvent.scroll(main);
    fireEvent.click(screen.getByRole('button', { name: '编程跳B' }));
    expect(await screen.findByRole('heading', { name: '页B' })).toBeInTheDocument();
    await waitFor(() => expect(main.scrollTop).toBe(0));

    // W4: StrictMode 下切回 A -> 必须准确恢复 A 的 320px
    fireEvent.click(screen.getByRole('tab', { name: '页A' }));
    expect(await screen.findByRole('heading', { name: '页A' })).toBeInTheDocument();
    await waitFor(() => expect(main.scrollTop).toBe(320));

    // W3: A 滚到 180px 后通过原生历史 navigate(-1)/navigate(1) 离页再返回 -> 保存并恢复 180px
    main.scrollTop = 180;
    fireEvent.scroll(main);
    fireEvent.click(screen.getByRole('button', { name: '原生后退' }));
    expect(await screen.findByRole('heading', { name: '页B' })).toBeInTheDocument();
    // 等本次进入的初始恢复完成，再模拟用户滚动，避免把加载阶段的自动滚动当作用户输入。
    await waitFor(() => expect(main.scrollTop).toBe(0));
    main.scrollTop = 250;
    fireEvent.scroll(main);
    fireEvent.click(screen.getByRole('button', { name: '原生前进' }));
    expect(await screen.findByRole('heading', { name: '页A' })).toBeInTheDocument();
    await waitFor(() => expect(main.scrollTop).toBe(180));

    // W2b: A 滚回顶部 0 离开 -> B 滚到 250 -> 返回 A 必须恢复 0（不继承 250）
    main.scrollTop = 0;
    fireEvent.scroll(main);
    fireEvent.click(screen.getByRole('tab', { name: '页B' }));
    expect(await screen.findByRole('heading', { name: '页B' })).toBeInTheDocument();
    await waitFor(() => expect(main.scrollTop).toBe(250));
    fireEvent.click(screen.getByRole('tab', { name: '页A' }));
    expect(await screen.findByRole('heading', { name: '页A' })).toBeInTheDocument();
    await waitFor(() => expect(main.scrollTop).toBe(0));
  });

  it('W6: preserves badInput draft flag across tab switches on both LoginLogsPage and OperationLogsPage so stale bad input never silently widens queries', async () => {
    const fetchedUrls: string[] = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      return Promise.resolve(okEnvelope({ items: [], total: 0, page: 1, page_size: 20 }));
    }) as typeof fetch;

    const registry = createModuleRegistry(appModules);
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok', user: makeSuperUser() }}
      >
        <MemoryRouter initialEntries={['/ops/login-logs']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('暂无登录日志')).toBeInTheDocument();
    // 先选定今天再打开弹窗，使开始/结束时间输入框可用，模拟浏览器原生 time 控件坏输入
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.click(await screen.findByRole('button', { name: '今天' }));
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    const startInput = (await screen.findByLabelText('开始时间')) as HTMLInputElement;
    Object.defineProperty(startInput, 'validity', {
      value: { badInput: true },
      configurable: true,
    });
    fireEvent.input(startInput);
    fireEvent.click(screen.getByRole('button', { name: '完成' }));

    const countBeforeSubmit = fetchedUrls.filter((u) => u.startsWith('/api/v1/ops/login-logs')).length;
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('开始时间格式无效');
    expect(fetchedUrls.filter((u) => u.startsWith('/api/v1/ops/login-logs'))).toHaveLength(
      countBeforeSubmit
    );

    // 切到操作日志页再切回登录日志页：再次点「查询」仍必须被坏输入标记拦截，绝不放宽条件发请求
    const mainNav = screen.getByRole('list', { name: '主导航' });
    fireEvent.click(within(mainNav).getByRole('link', { name: '操作日志' }));
    expect(await screen.findByText('暂无操作日志')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '登录日志' }));
    expect(await screen.findByText('暂无登录日志')).toBeInTheDocument();
    const countAfterReturn = fetchedUrls.filter((u) => u.startsWith('/api/v1/ops/login-logs')).length;
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('开始时间格式无效');
    expect(fetchedUrls.filter((u) => u.startsWith('/api/v1/ops/login-logs'))).toHaveLength(
      countAfterReturn
    );

    // 点「重置」清空坏输入并按默认条件重新查询
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('keeps the pre-navigation scroll snapshot through a short loading view and an early departure', async () => {
    let aReadyOnMount = true;
    function PageA() {
      const [ready, setReady] = useState(aReadyOnMount);
      useRestoreTabScroll('/a', ready);
      return <div data-loading={!ready}><button onClick={() => setReady(true)}>完成加载</button></div>;
    }
    function PageB() {
      useRestoreTabScroll('/b', true);
      const navigate = useNavigate();
      return <button onClick={() => void navigate(-1)}>历史后退</button>;
    }
    const registry = createModuleRegistry([{
      name: 'loading-scroll',
      routes: [{ path: '/a', title: 'A', element: <PageA /> }, { path: '/b', title: 'B', element: <PageB /> }],
      menus: [{ key: 'a', path: '/a', label: 'A', order: 1 }, { key: 'b', path: '/b', label: 'B', order: 2 }],
      permissions: [],
    }]);
    render(
      <StrictMode>
        <AppProviders initialSession={{ token: 'tok', user: { ...makeSuperUser(), menus: undefined } }}>
          <MemoryRouter initialEntries={['/a']}><AppRoutes registry={registry} /></MemoryRouter>
        </AppProviders>
      </StrictMode>
    );
    const main = document.querySelector('[data-slot="admin-main-scroll"]') as HTMLElement;
    let physicalTop = 0;
    Object.defineProperties(main, {
      scrollHeight: { configurable: true, value: 2400 },
      clientHeight: { configurable: true, value: 400 },
      // 模拟真实浏览器在新 DOM 变短后钳制 scrollTop；旧 DOM 快照仍可读到离页位置。
      scrollTop: {
        configurable: true,
        get: () => document.querySelector('[data-loading="true"]') ? 0 : physicalTop,
        set: (value: number) => { physicalTop = value; },
      },
    });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'A' })).toHaveAttribute('aria-selected', 'true'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    main.scrollTop = 600;
    aReadyOnMount = false;
    fireEvent.click(within(screen.getByRole('list', { name: '主导航' })).getByRole('link', { name: 'B' }));
    await waitFor(() => expect(main.scrollTop).toBe(0));
    main.scrollTop = 450;
    // 不触发 scroll 事件，验证原生历史导航依然从旧 DOM 保存最新位置。
    fireEvent.click(screen.getByRole('button', { name: '历史后退' }));
    expect(screen.getByRole('button', { name: '完成加载' })).toBeInTheDocument();
    fireEvent.scroll(main);
    // 加载尚未完成就再次离开，不能把临时 0 当作 A 的历史位置。
    fireEvent.click(screen.getByRole('tab', { name: 'B' }));
    await waitFor(() => expect(main.scrollTop).toBe(450));
    fireEvent.click(screen.getByRole('tab', { name: 'A' }));
    fireEvent.scroll(main);
    fireEvent.click(screen.getByRole('button', { name: '完成加载' }));
    await waitFor(() => expect(main.scrollTop).toBe(600));
    main.scrollTop = 125;
    fireEvent.scroll(main);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(main.scrollTop).toBe(125);
  });

  it.each([
    ['/ops/login-logs', '登录日志', '操作日志', '用户名'],
    ['/ops/operation-logs', '操作日志', '登录日志', '操作人'],
  ])('captures native bad input without input/change on %s during query, blur and unmount', async (path, title, otherTitle, usernameLabel) => {
    const fetchedUrls: string[] = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      fetchedUrls.push(String(input));
      return Promise.resolve(okEnvelope({ items: [], total: 0, page: 1, page_size: 20 }));
    }) as typeof fetch;
    render(
      <AppProviders initialSession={{ token: 'tok', user: makeSuperUser() }}>
        <MemoryRouter initialEntries={[path]}><AppRoutes registry={createModuleRegistry(appModules)} /></MemoryRouter>
      </AppProviders>
    );
    await screen.findByText(title === '登录日志' ? '暂无登录日志' : '暂无操作日志');
    fireEvent.change(screen.getByLabelText(usernameLabel), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.click(await screen.findByRole('button', { name: '今天' }));
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    const start = (await screen.findByLabelText('开始时间')) as HTMLInputElement;
    Object.defineProperty(start, 'validity', { configurable: true, value: { badInput: true } });
    const before = fetchedUrls.length;
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    expect(screen.getByRole('alert')).toHaveTextContent('开始时间格式无效');
    expect(fetchedUrls).toHaveLength(before);
    fireEvent.blur(start);
    expect(screen.getByRole('button', { name: '清空时间范围' })).toBeInTheDocument();
    const nav = screen.getByRole('list', { name: '主导航' });
    fireEvent.click(within(nav).getByRole('link', { name: otherTitle }));
    fireEvent.click(screen.getByRole('tab', { name: title }));
    expect(screen.getByLabelText(usernameLabel)).toHaveValue('draft');
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    expect(screen.getByRole('alert')).toHaveTextContent('开始时间格式无效');
    fireEvent.click(screen.getByRole('button', { name: '清空时间范围' }));
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.click(await screen.findByRole('button', { name: '今天' }));
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    const end = (await screen.findByLabelText('结束时间')) as HTMLInputElement;
    Object.defineProperty(end, 'validity', { configurable: true, value: { badInput: true } });
    // fireEvent.click 不发 blur，模拟直接编程式离页；卸载必须补存未上报的坏输入。
    fireEvent.click(screen.getByRole('tab', { name: otherTitle }));
    fireEvent.click(screen.getByRole('tab', { name: title }));
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    expect(screen.getByRole('alert')).toHaveTextContent('结束时间格式无效');
  });

  it.each([
    ['/ops/login-logs', '暂无登录日志', '用户名'],
    ['/ops/operation-logs', '暂无操作日志', '操作人'],
  ])('clears native incomplete date fragments on %s for clear and page reset', async (path, emptyText, usernameLabel) => {
    const fetchedUrls: string[] = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      fetchedUrls.push(String(input));
      return Promise.resolve(okEnvelope({ items: [], total: 0, page: 1, page_size: 20 }));
    }) as typeof fetch;
    render(
      <AppProviders initialSession={{ token: 'tok', user: makeSuperUser() }}>
        <MemoryRouter initialEntries={[path]}><AppRoutes registry={createModuleRegistry(appModules)} /></MemoryRouter>
      </AppProviders>
    );
    await screen.findByText(emptyText);
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.click(await screen.findByRole('button', { name: '今天' }));
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    const start = (await screen.findByLabelText('开始时间')) as HTMLInputElement;
    let nativeBad = true;
    Object.defineProperties(start, {
      validity: { configurable: true, get: () => ({ badInput: nativeBad }) },
      // 原生不完整输入的 value 为 ""，再次赋值 "" 才能清除内部片段。
      value: { configurable: true, get: () => '', set: (value: string) => { if (value === '') nativeBad = false; } },
    });
    fireEvent.input(start);
    expect(nativeBad).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '清空时间范围' }));
    expect(nativeBad).toBe(false);
    fireEvent.change(screen.getByLabelText(usernameLabel), { target: { value: 'cleared' } });
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() => expect(fetchedUrls.some((url) => url.includes('username=cleared'))).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.click(await screen.findByRole('button', { name: '今天' }));
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    const startAgain = (await screen.findByLabelText('开始时间')) as HTMLInputElement;
    nativeBad = true;
    Object.defineProperties(startAgain, {
      validity: { configurable: true, get: () => ({ badInput: nativeBad }) },
      value: { configurable: true, get: () => '', set: (value: string) => { if (value === '') nativeBad = false; } },
    });
    fireEvent.input(startAgain);
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    expect(nativeBad).toBe(false);
    fireEvent.change(screen.getByLabelText(usernameLabel), { target: { value: 'reset' } });
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() => expect(fetchedUrls.some((url) => url.includes('username=reset'))).toBe(true));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('W7: verifies 5xx hydrate retry creates single tab, full submit lock across tab/breadcrumb/close-all/other, cross-tab cache invalidation & Dept/MenuForm clear-to-null', async () => {
    // 1. 认证恢复 5xx 可重试错误 -> 不建标签 -> 重试成功后仅创建当前地址 1 个标签
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'persisted-tok');
    let hydrateAttempt = 0;
    const registry = createModuleRegistry(appModules);
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(okEnvelope({ items: [], total: 0, page: 1, page_size: 20 }))
    ) as typeof fetch;

    render(
      <AppProviders
        queryClient={new QueryClient()}
        fetchCurrentUser={() => {
          hydrateAttempt += 1;
          if (hydrateAttempt === 1) {
            return Promise.reject(new ApiError('Server down', 503, 50300, 'req-5xx'));
          }
          return Promise.resolve(makeSuperUser());
        }}
      >
        <MemoryRouter initialEntries={['/ops/login-logs']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('会话恢复失败')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: '已打开页面标签' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('暂无登录日志')).toBeInTheDocument();
    const tablist = screen.getByRole('tablist', { name: '已打开页面标签' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(1);
    expect(within(tablist).getByRole('tab', { name: '登录日志' })).toBeInTheDocument();
    cleanup();

    // 2. 全入口提交锁（标签切换、面包屑「控制台」、关闭全部/其他被拦；关闭非活动标签允许）+ 关闭左/右邻选择
    function LockPage() {
      const [locked, setLocked] = useState(false);
      useSubmitLock(locked, 'full-entry-lock');
      return (
        <div>
          <h1>LockPage</h1>
          <button type="button" onClick={() => setLocked((v) => !v)}>
            {locked ? '解除锁' : '开启锁'}
          </button>
        </div>
      );
    }

    const lockMod: ModuleDefinition = {
      name: 'lock-mod',
      publicRoutes: [],
      routes: [
        { path: '/p1', title: '第一页', element: <h1>Page1</h1> },
        { path: '/p2', title: '锁定页', element: <LockPage /> },
        { path: '/p3', title: '第三页', element: <h1>Page3</h1> },
      ],
      menus: [
        { key: 'p1', label: '第一页', path: '/p1', order: 1 },
        { key: 'p2', label: '锁定页', path: '/p2', order: 2 },
        { key: 'p3', label: '第三页', path: '/p3', order: 3 },
      ],
      permissions: [],
    };
    const lockRegistry = createModuleRegistry([lockMod]);

    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{
          token: 'tok',
          user: { ...makeSuperUser(), menus: undefined },
        }}
      >
        <MemoryRouter initialEntries={['/p1']}>
          <AppRoutes registry={lockRegistry} />
        </MemoryRouter>
      </AppProviders>
    );

    const nav = screen.getByRole('list', { name: '主导航' });
    fireEvent.click(within(nav).getByRole('link', { name: '锁定页' }));
    fireEvent.click(within(nav).getByRole('link', { name: '第三页' }));
    fireEvent.click(screen.getByRole('tab', { name: '锁定页' }));
    expect(await screen.findByText('LockPage')).toBeInTheDocument();

    // 开启提交锁：点标签、点面包屑「控制台」、点「关闭全部」均被阻止
    fireEvent.click(screen.getByRole('button', { name: '开启锁' }));
    fireEvent.click(screen.getByRole('tab', { name: '第一页' }));
    expect(screen.getByText('LockPage')).toBeInTheDocument();

    const breadcrumb = screen.getByRole('navigation', { name: 'breadcrumb' });
    fireEvent.click(within(breadcrumb).getByRole('link', { name: '控制台' }));
    expect(screen.getByText('LockPage')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '标签操作' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '关闭全部' }));
    expect(screen.getByText('LockPage')).toBeInTheDocument();

    // 关闭非活动标签「第三页」仍被允许，不影响正在提交的锁定页
    fireEvent.click(screen.getByRole('button', { name: '关闭 第三页' }));
    expect(screen.queryByRole('tab', { name: '第三页' })).not.toBeInTheDocument();
    expect(screen.getByText('LockPage')).toBeInTheDocument();

    // 解锁后关闭活动中间标签「锁定页」-> 优先激活左侧「第一页」
    fireEvent.click(screen.getByRole('button', { name: '解除锁' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭 锁定页' }));
    expect(await screen.findByText('Page1')).toBeInTheDocument();
    cleanup();

    // 3. 跨标签数据失效：A 离页后被外部失效，返回 A 按保存的已应用条件重取
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let rolesFetchCount = 0;
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/system/roles')) {
        rolesFetchCount += 1;
        return Promise.resolve(
          okEnvelope({
            items: [
              {
                id: '1',
                code: 'ops_role',
                name: rolesFetchCount > 1 ? '更新后角色' : '初始角色',
                data_scope: 1,
                sort: 1,
                status: 1,
                remark: '',
                created_at: '2026-12-08T08:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          })
        );
      }
      return Promise.resolve(okEnvelope([]));
    }) as typeof fetch;

    render(
      <AppProviders
        queryClient={queryClient}
        initialSession={{ token: 'tok', user: makeSuperUser() }}
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('初始角色')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('按角色名称筛选'), { target: { value: '草稿名' } });
    fireEvent.click(within(screen.getByRole('list', { name: '主导航' })).getByRole('link', { name: '部门管理' }));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['system', 'roles'] });
    });
    fireEvent.click(screen.getByRole('tab', { name: '角色管理' }));
    expect(await screen.findByText('更新后角色')).toBeInTheDocument();
    expect(screen.getByLabelText('按角色名称筛选')).toHaveValue('草稿名');
    cleanup();

    // 4. DeptFormDialog 清除上级部门提交 parent_id: null + MenuFormDialog 超管清除上级/图标/权限码提交显式 null
    let deptPayload: Record<string, unknown> | null = null;
    let menuPayload: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/system/depts/2' && init?.method === 'PUT') {
        deptPayload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        return Promise.resolve(okEnvelope({ id: '2', parent_id: null, name: '研发中心' }));
      }
      if (url === '/api/v1/system/menus/2' && init?.method === 'PUT') {
        menuPayload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        return Promise.resolve(okEnvelope({ id: '2', parent_id: null, icon: null, permission_code: null }));
      }
      return Promise.resolve(okEnvelope([]));
    }) as typeof fetch;

    const deptNode = {
      id: '2',
      parent_id: '1',
      ancestors: '/1/',
      name: '研发中心',
      sort: 1,
      status: 1 as const,
      remark: '',
      created_at: '2026-12-08T08:00:00+08:00',
      updated_at: '2026-12-08T08:00:00+08:00',
      children: [],
    };
    render(
      <AppProviders queryClient={new QueryClient()} disableAutoHydrate>
        <DeptFormDialog
          open
          editingDept={deptNode}
          deptTree={[
            {
              ...deptNode,
              id: '1',
              parent_id: null,
              ancestors: '/',
              name: '总公司',
              children: [deptNode],
            },
          ]}
          onOpenChange={() => {}}
          onSaved={() => {}}
        />
      </AppProviders>
    );

    fireEvent.click(screen.getByRole('button', { name: '清除上级部门' }));
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(deptPayload).not.toBeNull());
    expect(deptPayload?.['parent_id']).toBeNull();
    cleanup();

    const menuNode = {
      id: '2',
      parent_id: '1',
      code: 'system.users',
      type: 2 as const,
      title: '管理员管理',
      icon: 'Users',
      route_path: '/system/users',
      permission_code: 'system:user:list',
      sort: 10,
      visible: true,
      status: 1 as const,
      created_at: '2026-12-08T08:00:00+08:00',
      updated_at: '2026-12-08T08:00:00+08:00',
      children: [],
    };
    render(
      <AppProviders queryClient={new QueryClient()} disableAutoHydrate>
        <MenuFormDialog
          open
          editingMenu={menuNode}
          menuTree={[
            {
              ...menuNode,
              id: '1',
              parent_id: null,
              code: 'system',
              type: 1,
              title: '系统管理',
              route_path: null,
              permission_code: null,
              children: [menuNode],
            },
          ]}
          permissionOptions={[{ code: 'system:user:list', module: 'system' }]}
          canManageAuthorization
          onOpenChange={() => {}}
          onSaved={() => {}}
        />
      </AppProviders>
    );

    fireEvent.click(screen.getByRole('button', { name: '清除上级菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '清除菜单图标' }));
    fireEvent.click(screen.getByRole('button', { name: '清空权限选择' }));
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(menuPayload).not.toBeNull());
    expect(menuPayload?.['parent_id']).toBeNull();
    expect(menuPayload?.['icon']).toBeNull();
    expect(menuPayload?.['permission_code']).toBeNull();
  });
});
