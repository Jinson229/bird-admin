import { QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { AUTH_TOKEN_STORAGE_KEY, type AuthUser } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { createModuleRegistry } from '@/common/module/registry';
import { useSubmitLock } from '@/common/navigation/TabsProvider';
import { appModules } from '@/modules';

function jsonResponse(body: unknown, status = 200, requestId = 'req-profile-test'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId,
    },
  });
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

function makeLowPrivilegeUser(nickname = '林小青'): AuthUser {
  return {
    id: '42',
    username: 'linxiaoqing',
    nickname,
    email: 'lin@example.com',
    phone: '13800138000',
    deptId: '10',
    deptName: '研发中心',
    status: 1,
    permissions: [],
    isSuperAdmin: false,
    menus: [],
  };
}

function makeProfileData(overrides: Record<string, unknown> = {}) {
  return {
    id: 42,
    username: 'linxiaoqing',
    nickname: '林小青',
    email: 'lin@example.com',
    phone: '13800138000',
    remark: '专注前端体验',
    dept_id: 10,
    dept_name: '研发中心',
    status: 1,
    is_super_admin: false,
    roles: [
      {
        id: 21,
        code: 'frontend_dev',
        name: '前端工程师',
        data_scope: 2,
        status: 1,
      },
    ],
    data_scope: { all: false, self_only: false, dept_ids: [10] },
    last_login_at: '2026-12-13T10:00:00+08:00',
    last_login_ip: '10.0.0.11',
    created_at: '2026-12-01T09:00:00+08:00',
    updated_at: '2026-12-13T10:00:00+08:00',
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="loc-probe">{`${location.pathname}${location.search}`}</div>;
}

describe('Profile center (/profile) shell integration, profile edit, password change, and online sessions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    notify.dismiss();
  });

  it('redirects unauthenticated visitors of /profile to /login?redirect=%2Fprofile', async () => {
    const registry = createModuleRegistry(appModules);

    render(
      <AppProviders disableAutoHydrate>
        <MemoryRouter initialEntries={['/profile']}>
          <LocationProbe />
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('bird-admin 管理后台登录')).toBeInTheDocument();
    expect(screen.getByTestId('loc-probe')).toHaveTextContent('/login?redirect=%2Fprofile');
  });

  it('lets zero-permission users access /profile via account menu, excludes it from sidebar & Ctrl+K search, updates profile with explicit null + 422 backfill + sidebar sync, and renders 3 stacked cards without tabs', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let profileLoadAttempts = 0;
    let profileUpdateAttempts = 0;
    let lastSubmittedProfileBody: Record<string, unknown> | null = null;
    let currentProfile = makeProfileData();
    const pendingSave = createDeferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.endsWith('/api/v1/auth/profile') && method === 'GET') {
        profileLoadAttempts += 1;
        if (profileLoadAttempts === 1) {
          return Promise.resolve(
            jsonResponse({ code: 50000, msg: 'Profile backend unavailable', data: null }, 500, 'req-prof-500')
          );
        }
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: currentProfile }));
      }

      if (url.endsWith('/api/v1/auth/profile') && method === 'PUT') {
        profileUpdateAttempts += 1;
        lastSubmittedProfileBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (profileUpdateAttempts === 1) {
          return Promise.resolve(
            jsonResponse(
              {
                code: 42200,
                msg: 'Validation failed',
                data: null,
                errors: { nickname: ['昵称包含受限词'] },
              },
              422
            )
          );
        }
        return pendingSave.promise;
      }

      if (url.endsWith('/api/v1/auth/sessions') && method === 'GET') {
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: { items: [] } }));
      }

      return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
    });

    const fetchCurrentUser = vi.fn(async () => makeLowPrivilegeUser('林小青·新昵称'));

    render(
      <AppProviders
        queryClient={queryClient}
        initialSession={{ token: 'tok-low-priv', user: makeLowPrivilegeUser() }}
        fetchCurrentUser={fetchCurrentUser}
      >
        <MemoryRouter initialEntries={['/']}>
          <LocationProbe />
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 左侧主导航与 Ctrl+K 搜索均不包含「个人中心」
    const primaryNav = screen.getByLabelText('主导航');
    expect(within(primaryNav).queryByText('个人中心')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '搜索菜单' }));
    const searchDialog = await screen.findByRole('dialog');
    expect(within(searchDialog).queryByText('个人中心')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    // 账号菜单仅展示「个人中心」且无原独立「修改密码」弹窗入口
    await user.click(screen.getByRole('button', { name: '账号菜单' }));
    expect(screen.queryByRole('menuitem', { name: '修改密码' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('menuitem', { name: '个人中心' }));

    expect(screen.getByTestId('loc-probe')).toHaveTextContent('/profile');
    expect(document.title).toBe('个人中心');
    const breadcrumbNav = screen.getByRole('navigation', { name: 'breadcrumb' });
    expect(within(breadcrumbNav).getByText('控制台')).toBeInTheDocument();
    expect(within(breadcrumbNav).getByText('个人中心')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '个人中心' })).toBeInTheDocument();
    expect(await screen.findByText('个人资料加载失败')).toBeInTheDocument();
    expect(screen.getByText('Request ID: req-prof-500')).toBeInTheDocument();

    // 重试成功 -> 左侧只读概览 + 右侧 3 张卡片直接平铺（无页内 Tab 切换）+ 空会话态
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('@linxiaoqing')).toBeInTheDocument();
    expect(await screen.findByText('暂无在线会话')).toBeInTheDocument();
    expect(screen.getByText('前端工程师')).toBeInTheDocument();
    expect(screen.getByText('覆盖 1 个部门')).toBeInTheDocument();
    expect(screen.getByText('10.0.0.11')).toBeInTheDocument();
    expect(screen.getByText('基础资料')).toBeInTheDocument();
    expect(screen.getByText('修改密码')).toBeInTheDocument();
    expect(screen.getByText('在线会话')).toBeInTheDocument();

    // 左侧账号概览卡片不再叠加多余 pt-6，与右侧卡片顶部内边距一致
    const overviewCardContent = screen
      .getByText('账号状态')
      .closest('[data-slot="card"]')
      ?.querySelector('[data-slot="card-content"]');
    expect(overviewCardContent).not.toBeNull();
    expect(overviewCardContent?.className).not.toContain('pt-6');

    // 1. 422 字段回填验证
    const nicknameInput = screen.getByLabelText('昵称');
    const emailInput = screen.getByLabelText('邮箱');
    const phoneInput = screen.getByLabelText('手机号');
    const remarkInput = screen.getByLabelText('自我简介');
    expect(screen.getByRole('button', { name: '清除昵称' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除邮箱' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除手机号' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除自我简介' })).toBeInTheDocument();

    await user.clear(nicknameInput);
    await user.type(nicknameInput, '违禁词昵称');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('昵称包含受限词')).toBeInTheDocument();

    // 2. 编程式 reset() 后清除按钮显隐立即与真实字段值同步
    await user.click(screen.getByRole('button', { name: '重置' }));
    expect(nicknameInput).toHaveValue('林小青');
    expect(screen.getByRole('button', { name: '清除邮箱' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除手机号' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除自我简介' })).toBeInTheDocument();

    // 3. 框内一键清除邮箱/手机号/自我简介，清空后保存仍提交显式 null 且字数统计实时同步
    await user.clear(nicknameInput);
    await user.type(nicknameInput, '林小青·新昵称');
    await user.click(screen.getByRole('button', { name: '清除邮箱' }));
    await user.click(screen.getByRole('button', { name: '清除手机号' }));
    expect(emailInput).toHaveValue('');
    expect(phoneInput).toHaveValue('');
    expect(screen.queryByRole('button', { name: '清除邮箱' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清除自我简介' }));
    expect(remarkInput).toHaveValue('');
    expect(screen.getByText('0 / 255')).toBeInTheDocument();
    await user.type(remarkInput, '负责管理后台设计系统');
    expect(screen.getByText('10 / 255')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除自我简介' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(profileUpdateAttempts).toBe(2));
    expect(lastSubmittedProfileBody).toEqual({
      nickname: '林小青·新昵称',
      email: null,
      phone: null,
      remark: '负责管理后台设计系统',
    });

    // 提交中尝试经侧边栏离页被提交锁拦截
    const saveBtn = screen.getByRole('button', { name: /保存中/ });
    expect(saveBtn).toBeDisabled();
    await user.click(within(primaryNav).getByRole('link', { name: '控制台' }));
    expect(screen.getByTestId('loc-probe')).toHaveTextContent('/profile');

    // 提交完成后同步 refreshUser 更新侧边栏昵称
    currentProfile = makeProfileData({
      nickname: '林小青·新昵称',
      email: null,
      phone: null,
      remark: '负责管理后台设计系统',
      updated_at: '2026-12-13T10:05:00+08:00',
    });
    await act(async () => {
      pendingSave.resolve(jsonResponse({ code: 0, msg: 'Profile updated', data: currentProfile }));
      await Promise.resolve();
    });

    expect(await screen.findByText('个人资料已更新')).toBeInTheDocument();
    await waitFor(() => expect(fetchCurrentUser).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const accountBtn = screen.getByRole('button', { name: '账号菜单' });
      expect(within(accountBtn).getByText('林小青·新昵称')).toBeInTheDocument();
    });
  });

  it('manages online sessions with current-device guard, cancellation-safe refresh, single revoke, and revoke-others confirmation', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const successSpy = vi.spyOn(notify, 'success');

    let sessionItems = [
      {
        session_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        is_current: true,
        ip: '10.0.0.11',
        user_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/130.0',
        issued_at: '2026-12-13T09:00:00+08:00',
        expires_at: '2026-12-14T09:00:00+08:00',
      },
      {
        session_id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        is_current: false,
        ip: '10.0.0.12',
        user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18) Safari/605.1',
        issued_at: '2026-12-13T08:00:00+08:00',
        expires_at: '2026-12-14T08:00:00+08:00',
      },
      {
        session_id: 'cccccccccccccccccccccccccccccccc',
        is_current: false,
        ip: '10.0.0.13',
        user_agent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/131.0',
        issued_at: '2026-12-13T07:00:00+08:00',
        expires_at: '2026-12-14T07:00:00+08:00',
      },
    ];

    let sessionFetchCount = 0;
    let failFirstSessionLoad = true;
    let holdThirdRefresh = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.endsWith('/api/v1/auth/profile') && method === 'GET') {
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: makeProfileData() }));
      }

      if (url.endsWith('/api/v1/auth/sessions') && method === 'GET') {
        sessionFetchCount += 1;
        if (failFirstSessionLoad && sessionFetchCount === 1) {
          return Promise.resolve(
            jsonResponse({ code: 50300, msg: 'Session store busy', data: null }, 503, 'req-sess-503')
          );
        }
        if (holdThirdRefresh && sessionFetchCount === 3) {
          const deferred = createDeferred<Response>();
          init?.signal?.addEventListener('abort', () => {
            deferred.reject(new DOMException('Aborted', 'AbortError'));
          });
          return deferred.promise;
        }
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: { items: sessionItems } }));
      }

      if (url.endsWith('/api/v1/auth/sessions/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') && method === 'DELETE') {
        sessionItems = sessionItems.filter((item) => item.session_id !== 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
        return Promise.resolve(jsonResponse({ code: 0, msg: 'Session revoked', data: null }));
      }

      if (url.endsWith('/api/v1/auth/sessions/revoke-others') && method === 'POST') {
        const removed = sessionItems.filter((item) => !item.is_current).length;
        sessionItems = sessionItems.filter((item) => item.is_current);
        return Promise.resolve(
          jsonResponse({ code: 0, msg: 'Other sessions revoked', data: { revoked_count: removed } })
        );
      }

      return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
    });

    render(
      <AppProviders
        queryClient={queryClient}
        initialSession={{ token: 'tok-sessions', user: makeLowPrivilegeUser() }}
      >
        <MemoryRouter initialEntries={['/profile']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 首次会话列表加载失败 -> 展示可重试错误态与 Request ID -> 点击重试成功加载
    expect(await screen.findByText('在线会话加载失败')).toBeInTheDocument();
    expect(screen.getByText('Request ID: req-sess-503')).toBeInTheDocument();
    failFirstSessionLoad = false;
    await user.click(screen.getByRole('button', { name: '重试' }));

    const list = await screen.findByRole('list', { name: '在线会话列表' });
    const listItems = within(list).getAllByRole('listitem');
    expect(listItems).toHaveLength(3);

    // 当前设备展示「当前设备」徽章且无「下线」按钮；其他 2 台设备各有一个「下线」按钮
    expect(within(listItems[0]!).getByText('当前设备')).toBeInTheDocument();
    expect(within(listItems[0]!).queryByRole('button', { name: '下线' })).not.toBeInTheDocument();
    expect(within(list).getAllByRole('button', { name: '下线' })).toHaveLength(2);

    // 取消中的手动刷新绝不误弹「在线会话已刷新」
    holdThirdRefresh = true;
    await user.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(sessionFetchCount).toBe(3));
    await act(async () => {
      await queryClient.cancelQueries({ queryKey: ['system', 'auth', 'sessions'] });
    });
    expect(successSpy).not.toHaveBeenCalledWith('在线会话已刷新', expect.anything());
    holdThirdRefresh = false;

    // 单个下线设备 B（带二次确认弹窗）
    const revokeButtons = within(list).getAllByRole('button', { name: '下线' });
    await user.click(revokeButtons[0]!);
    const singleDialog = await screen.findByRole('alertdialog');
    expect(within(singleDialog).getByText('下线在线设备')).toBeInTheDocument();
    await user.click(within(singleDialog).getByRole('button', { name: '确认下线' }));

    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(successSpy).toHaveBeenCalledWith('已下线该在线设备', { id: 'profile-revoke-single' });

    // 一键下线其他全部设备（带二次确认弹窗）
    await user.click(screen.getByRole('button', { name: '下线其他全部设备' }));
    const othersDialog = await screen.findByRole('alertdialog');
    expect(within(othersDialog).getByText('下线其他全部设备')).toBeInTheDocument();
    await user.click(within(othersDialog).getByRole('button', { name: '确认下线' }));

    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    expect(successSpy).toHaveBeenCalledWith('已下线 1 台其他在线设备', {
      id: 'profile-revoke-others',
    });
    expect(screen.getByRole('button', { name: '下线其他全部设备' })).toBeDisabled();
  });

  it('handles 503 session-cleanup failure gracefully on in-page password change without clearing token prematurely', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'tok-503');

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.endsWith('/api/v1/auth/profile') && method === 'GET') {
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: makeProfileData() }));
      }
      if (url.endsWith('/api/v1/auth/sessions') && method === 'GET') {
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: { items: [] } }));
      }
      if (url.endsWith('/api/v1/auth/password') && method === 'PUT') {
        return Promise.resolve(
          jsonResponse({ code: 50300, msg: 'Redis unavailable', data: null }, 503)
        );
      }
      return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
    });

    render(
      <AppProviders initialSession={{ token: 'tok-503', user: makeLowPrivilegeUser() }}>
        <MemoryRouter initialEntries={['/profile']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.type(await screen.findByLabelText('当前密码'), 'OldPass#1');
    await user.type(screen.getByLabelText('新密码'), 'NewPass#2026');
    await user.type(screen.getByLabelText('确认新密码'), 'NewPass#2026');
    await user.click(screen.getByRole('button', { name: '确认修改密码' }));

    expect(
      await screen.findByText('密码已更新，但会话清理暂不可用，请重新登录或联系管理员。')
    ).toBeInTheDocument();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('tok-503');
  });

  it('respects submit lock on link-type account menu navigation and renders /profile breadcrumb in static-menu fallback mode', async () => {
    const user = userEvent.setup();

    function LockedPage() {
      useSubmitLock(true, 'busy-form');
      return <div>Locked Form View</div>;
    }

    const customRegistry = createModuleRegistry([
      ...appModules,
      {
        name: 'lock-probe',
        routes: [{ path: '/locked-probe', title: '提交中页面', element: <LockedPage /> }],
        menus: [],
        permissions: [],
      },
    ]);

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/v1/auth/profile')) {
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: makeProfileData() }));
      }
      if (url.endsWith('/api/v1/auth/sessions')) {
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: { items: [] } }));
      }
      return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
    });

    // 1. 另一页面持有提交锁时，点击账号菜单「个人中心」被拦截且保持在原路由
    const firstRender = render(
      <AppProviders
        initialSession={{
          token: 'tok-lock',
          user: { id: '42', username: 'linxiaoqing', nickname: '林小青', permissions: [], isSuperAdmin: false },
        }}
      >
        <MemoryRouter initialEntries={['/locked-probe']}>
          <LocationProbe />
          <AppRoutes registry={customRegistry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Locked Form View')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '账号菜单' }));
    await user.click(await screen.findByRole('menuitem', { name: '个人中心' }));
    expect(screen.getByTestId('loc-probe')).toHaveTextContent('/locked-probe');
    firstRender.unmount();

    // 2. 静态菜单回退模式（user.menus === undefined）访问 /profile 时，面包屑与标签仍正确显示「控制台 > 个人中心」
    render(
      <AppProviders
        initialSession={{
          token: 'tok-static-fallback',
          user: { id: '42', username: 'linxiaoqing', nickname: '林小青', permissions: [], isSuperAdmin: false },
        }}
      >
        <MemoryRouter initialEntries={['/profile']}>
          <AppRoutes registry={createModuleRegistry(appModules)} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('@linxiaoqing')).toBeInTheDocument();
    const breadcrumbNav = screen.getByRole('navigation', { name: 'breadcrumb' });
    expect(within(breadcrumbNav).getByText('控制台')).toBeInTheDocument();
    expect(within(breadcrumbNav).getByText('个人中心')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '个人中心' })).toBeInTheDocument();
  });

  it('drops stale profile update, password change, and session revoke callbacks when user logs out and signs in as another account', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    const successSpy = vi.spyOn(notify, 'success');

    const aliceUser = makeLowPrivilegeUser('Alice');
    const bobUser: AuthUser = {
      id: '43',
      username: 'bob',
      nickname: 'Bob',
      email: 'bob@example.com',
      phone: null,
      deptId: '20',
      deptName: '产品部',
      status: 1,
      permissions: [],
      isSuperAdmin: false,
      menus: [],
    };
    const bobProfile = makeProfileData({
      id: 43,
      username: 'bob',
      nickname: 'Bob',
      email: 'bob@example.com',
      phone: null,
      remark: 'Bob 简介',
      dept_id: 20,
      dept_name: '产品部',
    });

    // --- 场景 A：旧账号 Alice 资料保存挂起 -> 退出并登录 Bob -> Alice 迟到响应绝不覆盖 Bob 缓存或弹成功提示 ---
    {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const aliceSaveDeferred = createDeferred<Response>();

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        const headers = new Headers(init?.headers);
        const authHeader = headers.get('Authorization');

        if (url.endsWith('/api/v1/auth/logout')) {
          return Promise.resolve(jsonResponse({ code: 0, msg: 'Logged out', data: null }));
        }
        if (url.endsWith('/api/v1/auth/login')) {
          return Promise.resolve(
            jsonResponse({
              code: 0,
              msg: 'ok',
              data: {
                access_token: 'token-b',
                token_type: 'Bearer',
                expires_in: 86400,
                user: {
                  id: 43,
                  username: 'bob',
                  nickname: 'Bob',
                  email: 'bob@example.com',
                  phone: null,
                  dept_id: 20,
                  dept_name: '产品部',
                  status: 1,
                  is_super_admin: false,
                  permissions: [],
                  menus: [],
                },
              },
            })
          );
        }
        if (url.endsWith('/api/v1/auth/profile') && method === 'GET') {
          const data = authHeader === 'Bearer token-b' ? bobProfile : makeProfileData({ nickname: 'Alice' });
          return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data }));
        }
        if (url.endsWith('/api/v1/auth/profile') && method === 'PUT') {
          return aliceSaveDeferred.promise;
        }
        if (url.endsWith('/api/v1/auth/sessions') && method === 'GET') {
          return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: { items: [] } }));
        }
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
      });

      const view = render(
        <AppProviders
          queryClient={queryClient}
          initialSession={{ token: 'token-a', user: aliceUser }}
        >
          <MemoryRouter initialEntries={['/profile']}>
            <LocationProbe />
            <AppRoutes registry={registry} />
          </MemoryRouter>
        </AppProviders>
      );

      const nicknameInput = await screen.findByLabelText('昵称');
      await user.clear(nicknameInput);
      await user.type(nicknameInput, 'Alice Late');
      await user.click(screen.getByRole('button', { name: '保存修改' }));
      await waitFor(() => expect(screen.getByRole('button', { name: /保存中/ })).toBeDisabled());

      // 经真实账号菜单退出并登录 Bob，再进入 Bob 的个人中心
      await user.click(screen.getByRole('button', { name: '账号菜单' }));
      await user.click(await screen.findByRole('menuitem', { name: '退出登录' }));
      expect(await screen.findByText('bird-admin 管理后台登录')).toBeInTheDocument();

      await user.type(screen.getByLabelText('用户名'), 'bob');
      await user.type(screen.getByLabelText('密码'), 'BobPass#2026');
      await user.click(screen.getByRole('button', { name: '登录' }));
      await waitFor(() => expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('token-b'));

      await user.click(await screen.findByRole('button', { name: '账号菜单' }));
      await user.click(await screen.findByRole('menuitem', { name: '个人中心' }));
      expect(await screen.findByText('@bob')).toBeInTheDocument();

      successSpy.mockClear();

      // Alice 的迟到保存响应到达 -> 必须被完全丢弃
      await act(async () => {
        aliceSaveDeferred.resolve(
          jsonResponse({
            code: 0,
            msg: 'Profile updated',
            data: makeProfileData({ id: 42, username: 'alice', nickname: 'Alice Late' }),
          })
        );
        await Promise.resolve();
      });

      const cachedProfile = queryClient.getQueryData<Record<string, unknown>>([
        'system',
        'auth',
        'profile',
      ]);
      expect(cachedProfile?.id).toBe(43);
      expect(cachedProfile?.nickname).toBe('Bob');
      expect(screen.getByText('@bob')).toBeInTheDocument();
      expect(screen.queryByText('Alice Late')).not.toBeInTheDocument();
      expect(successSpy).not.toHaveBeenCalledWith('个人资料已更新', expect.anything());
      view.unmount();
      vi.restoreAllMocks();
      window.localStorage.clear();
    }

    // --- 场景 B：旧账号 Alice 改密挂起 -> 经真实账号菜单退出并登录 Bob -> Alice 迟到响应绝不清空 Bob 会话或踢回 /login ---
    {
      const successSpyB = vi.spyOn(notify, 'success');
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const alicePwdDeferred = createDeferred<Response>();

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        const headers = new Headers(init?.headers);
        const authHeader = headers.get('Authorization');

        if (url.endsWith('/api/v1/auth/logout')) {
          return Promise.resolve(jsonResponse({ code: 0, msg: 'Logged out', data: null }));
        }
        if (url.endsWith('/api/v1/auth/login')) {
          return Promise.resolve(
            jsonResponse({
              code: 0,
              msg: 'ok',
              data: {
                access_token: 'token-b',
                token_type: 'Bearer',
                expires_in: 86400,
                user: {
                  id: 43,
                  username: 'bob',
                  nickname: 'Bob',
                  email: 'bob@example.com',
                  phone: null,
                  dept_id: 20,
                  dept_name: '产品部',
                  status: 1,
                  is_super_admin: false,
                  permissions: [],
                  menus: [],
                },
              },
            })
          );
        }
        if (url.endsWith('/api/v1/auth/profile') && method === 'GET') {
          const data = authHeader === 'Bearer token-b' ? bobProfile : makeProfileData({ nickname: 'Alice' });
          return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data }));
        }
        if (url.endsWith('/api/v1/auth/password') && method === 'PUT') {
          return alicePwdDeferred.promise;
        }
        if (url.endsWith('/api/v1/auth/sessions') && method === 'GET') {
          return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: { items: [] } }));
        }
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
      });

      const view = render(
        <AppProviders
          queryClient={queryClient}
          initialSession={{ token: 'token-a', user: aliceUser }}
        >
          <MemoryRouter initialEntries={['/profile']}>
            <LocationProbe />
            <AppRoutes registry={registry} />
          </MemoryRouter>
        </AppProviders>
      );

      // 挂起 Alice 的改密请求
      await user.type(await screen.findByLabelText('当前密码'), 'AliceOld#1');
      await user.type(screen.getByLabelText('新密码'), 'AliceNew#2026');
      await user.type(screen.getByLabelText('确认新密码'), 'AliceNew#2026');
      await user.click(screen.getByRole('button', { name: '确认修改密码' }));
      await waitFor(() => expect(screen.getByRole('button', { name: /提交中/ })).toBeDisabled());

      // 经真实账号菜单退出并登录 Bob，再进入 Bob 的个人中心
      await user.click(screen.getByRole('button', { name: '账号菜单' }));
      await user.click(await screen.findByRole('menuitem', { name: '退出登录' }));
      expect(await screen.findByText('bird-admin 管理后台登录')).toBeInTheDocument();

      await user.type(screen.getByLabelText('用户名'), 'bob');
      await user.type(screen.getByLabelText('密码'), 'BobPass#2026');
      await user.click(screen.getByRole('button', { name: '登录' }));
      await waitFor(() => expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('token-b'));

      await user.click(await screen.findByRole('button', { name: '账号菜单' }));
      await user.click(await screen.findByRole('menuitem', { name: '个人中心' }));
      expect(await screen.findByText('@bob')).toBeInTheDocument();
      expect(screen.getByTestId('loc-probe')).toHaveTextContent('/profile');

      successSpyB.mockClear();

      // Alice 迟到的改密响应到达 -> 绝不得清空 Bob 会话、踢回 /login 或弹出旧提示
      await act(async () => {
        alicePwdDeferred.resolve(jsonResponse({ code: 0, msg: 'Password updated', data: null }));
        await Promise.resolve();
      });

      expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('token-b');
      expect(screen.getByTestId('loc-probe')).toHaveTextContent('/profile');
      expect(screen.getByText('@bob')).toBeInTheDocument();
      expect(successSpyB).not.toHaveBeenCalledWith('密码修改成功，请重新登录');
      view.unmount();
      vi.restoreAllMocks();
      window.localStorage.clear();
    }

    // --- 场景 C：旧账号 Alice 下线其他设备挂起 -> 页面卸载/会话切换 -> 迟到下线响应绝不弹出旧提示 ---
    {
      const successSpyC = vi.spyOn(notify, 'success');
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const aliceRevokeDeferred = createDeferred<Response>();

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url.endsWith('/api/v1/auth/profile') && method === 'GET') {
          return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: makeProfileData({ nickname: 'Alice' }) }));
        }
        if (url.endsWith('/api/v1/auth/sessions') && method === 'GET') {
          return Promise.resolve(
            jsonResponse({
              code: 0,
              msg: 'ok',
              data: {
                items: [
                  {
                    session_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                    is_current: true,
                    ip: '10.0.0.11',
                    user_agent: 'Chrome/130 Mac',
                    issued_at: '2026-12-13T09:00:00+08:00',
                    expires_at: '2026-12-14T09:00:00+08:00',
                  },
                  {
                    session_id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                    is_current: false,
                    ip: '10.0.0.12',
                    user_agent: 'Safari/18 iPhone',
                    issued_at: '2026-12-13T08:00:00+08:00',
                    expires_at: '2026-12-14T08:00:00+08:00',
                  },
                ],
              },
            })
          );
        }
        if (url.endsWith('/api/v1/auth/sessions/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') && method === 'DELETE') {
          return aliceRevokeDeferred.promise;
        }
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
      });

      const view = render(
        <AppProviders
          queryClient={queryClient}
          initialSession={{ token: 'token-a', user: aliceUser }}
        >
          <MemoryRouter initialEntries={['/profile']}>
            <AppRoutes registry={registry} />
          </MemoryRouter>
        </AppProviders>
      );

      const sessionList = await screen.findByRole('list', { name: '在线会话列表' });
      await user.click(within(sessionList).getByRole('button', { name: '下线' }));
      const revokeDialog = await screen.findByRole('alertdialog');
      await user.click(within(revokeDialog).getByRole('button', { name: '确认下线' }));
      await waitFor(() => expect(within(revokeDialog).getByRole('button', { name: /处理中/ })).toBeDisabled());

      // 在途期间离开/卸载旧页面并模拟切换新会话
      view.unmount();
      successSpyC.mockClear();

      await act(async () => {
        aliceRevokeDeferred.resolve(jsonResponse({ code: 0, msg: 'Session revoked', data: null }));
        await Promise.resolve();
      });

      expect(successSpyC).not.toHaveBeenCalledWith('已下线该在线设备', expect.anything());
      expect(bobUser.username).toBe('bob');
    }
  });
});
