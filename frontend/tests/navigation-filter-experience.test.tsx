import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import type { AuthUser } from '@/common/auth/AuthProvider';
import { createModuleRegistry } from '@/common/module/registry';
import { appModules } from '@/modules';
import { MenuFormDialog } from '@/modules/system/components/MenuFormDialog';
import { UserFormDialog } from '@/modules/system/components/UserFormDialog';

const originalFetch = globalThis.fetch;

function okEnvelope<T>(data: T, requestId = 'req-nav-exp'): Response {
  return new Response(JSON.stringify({ code: 0, msg: 'ok', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
  });
}

function makeFullSuperUser(): AuthUser {
  return {
    id: '1',
    username: 'superadmin',
    nickname: '超级管理员',
    email: null,
    phone: null,
    deptId: '1',
    deptName: '总公司',
    isSuperAdmin: true,
    permissions: [
      'system:user:list',
      'system:user:view',
      'system:user:create',
      'system:user:update',
      'system:role:list',
      'system:role:view',
      'system:dept:list',
      'system:menu:list',
      'system:menu:update',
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

describe('End-to-end navigation state preservation, scroll clamping, clearable forms & timezone date ranges', () => {
  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    window.localStorage.clear();
    document.title = 'bird-admin';
    vi.restoreAllMocks();
  });

  it('preserves Users/Roles/Depts/Logs state & clamped <main> scroll across tab roundtrips, resets on close/reopen, and submits whole-second ISO date ranges', async () => {
    const user = userEvent.setup();
    const requestedUrls: string[] = [];

    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.startsWith('/api/v1/system/users')) {
        return Promise.resolve(
          okEnvelope({
            items: [
              {
                id: '10',
                username: 'alice',
                nickname: '爱丽丝',
                email: null,
                phone: null,
                dept_id: '1',
                dept_name: '总公司',
                status: 1,
                is_super_admin: false,
                roles: [],
                last_login_at: null,
                created_at: '2026-12-08T08:00:00+08:00',
                remark: '',
              },
            ],
            total: 40,
            page: url.includes('page=2') ? 2 : 1,
            page_size: 20,
          })
        );
      }

      if (url.startsWith('/api/v1/system/roles/options')) {
        return Promise.resolve(okEnvelope([{ id: '1', code: 'editor', name: '编辑角色' }]));
      }

      if (url.startsWith('/api/v1/system/roles')) {
        return Promise.resolve(
          okEnvelope({
            items: [
              {
                id: '1',
                code: 'editor',
                name: '编辑角色',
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

      if (url.startsWith('/api/v1/system/depts/options')) {
        return Promise.resolve(okEnvelope([{ id: '1', parent_id: null, name: '总公司', children: [] }]));
      }

      if (url.startsWith('/api/v1/system/depts')) {
        return Promise.resolve(
          okEnvelope([
            {
              id: '1',
              parent_id: null,
              ancestors: '/',
              name: '总公司',
              sort: 1,
              status: 1,
              remark: '',
              created_at: '2026-12-08T08:00:00+08:00',
              updated_at: '2026-12-08T08:00:00+08:00',
              children: [
                {
                  id: '2',
                  parent_id: '1',
                  ancestors: '/1/',
                  name: '研发中心',
                  sort: 1,
                  status: 1,
                  remark: '',
                  created_at: '2026-12-08T08:00:00+08:00',
                  updated_at: '2026-12-08T08:00:00',
                  children: [],
                },
              ],
            },
          ])
        );
      }

      if (url.startsWith('/api/v1/ops/login-logs')) {
        return Promise.resolve(
          okEnvelope({
            items: [
              {
                id: '100',
                user_id: '1',
                username: 'superadmin',
                nickname: '超级管理员',
                action: 'login',
                status: 1,
                reason: '',
                client_ip: '127.0.0.1',
                request_id: 'req-ll-1',
                created_at: '2026-12-08T09:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          })
        );
      }

      if (url.startsWith('/api/v1/ops/operation-logs')) {
        return Promise.resolve(
          okEnvelope({
            items: [],
            total: 0,
            page: 1,
            page_size: 20,
          })
        );
      }

      return Promise.resolve(okEnvelope([]));
    }) as typeof fetch;

    const registry = createModuleRegistry(appModules);
    render(
      <AppProviders
        queryClient={new QueryClient()}
        initialSession={{ token: 'tok', user: makeFullSuperUser() }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 1. 管理员页：翻页到第 2 页 + 修改未提交草稿 + 设置 <main> scrollTop = 420
    expect(await screen.findByText('alice')).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('管理员管理'));
    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }));
    await waitFor(() => expect(requestedUrls.some((u) => u.includes('page=2'))).toBe(true));

    // 切换每页条数为 50：立即以 page=1&page_size=50 重新查询，后续标签往返保留该条数
    const usersUrlCount = () =>
      requestedUrls.filter((u) => u.startsWith('/api/v1/system/users?')).length;
    const usersRequestsBeforeSwitch = usersUrlCount();
    const pageSizeSelect = await screen.findByRole('combobox', { name: '每页条数' });
    await user.click(pageSizeSelect);
    await user.click(await screen.findByRole('option', { name: '50' }));
    await waitFor(() => {
      const usersUrls = requestedUrls.filter((u) => u.startsWith('/api/v1/system/users?'));
      expect(usersUrls.length).toBeGreaterThan(usersRequestsBeforeSwitch);
      const lastUsersUrl = usersUrls.at(-1) ?? '';
      expect(lastUsersUrl).toContain('page=1');
      expect(lastUsersUrl).toContain('page_size=50');
    });

    fireEvent.change(screen.getByLabelText('按用户名筛选'), { target: { value: 'unsubmitted_draft' } });

    const mainScroll = document.querySelector('[data-slot="admin-main-scroll"]') as HTMLElement;
    expect(mainScroll).not.toBeNull();
    Object.defineProperty(mainScroll, 'scrollHeight', { value: 600, configurable: true });
    Object.defineProperty(mainScroll, 'clientHeight', { value: 400, configurable: true });
    mainScroll.scrollTop = 420;

    // 2. 切到部门页收起「总公司」子树，验证树展开状态保存
    const mainNav = screen.getByRole('list', { name: '主导航' });
    fireEvent.click(within(mainNav).getByRole('link', { name: '部门管理' }));
    expect(await screen.findByText('研发中心')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收起 总公司' }));
    expect(screen.queryByText('研发中心')).not.toBeInTheDocument();

    // 3. 切回管理员页：恢复第 2 页、未提交草稿，且 <main>.scrollTop 被钳制在 600 - 400 = 200
    const tablist = screen.getByRole('tablist', { name: '已打开页面标签' });
    fireEvent.click(within(tablist).getByRole('tab', { name: '管理员管理' }));
    expect(await screen.findByText('alice')).toBeInTheDocument();
    expect(screen.getByLabelText('按用户名筛选')).toHaveValue('unsubmitted_draft');
    expect(screen.getByRole('combobox', { name: '每页条数' })).toHaveTextContent('50');
    await waitFor(() => expect(mainScroll.scrollTop).toBe(200));

    // 切回部门页：收起态依然保留（「研发中心」保持隐藏）
    fireEvent.click(within(tablist).getByRole('tab', { name: '部门管理' }));
    expect(await screen.findByText('总公司')).toBeInTheDocument();
    expect(screen.queryByText('研发中心')).not.toBeInTheDocument();

    // 4. 关闭管理员标签并重开：状态重置为空草稿与第 1 页
    fireEvent.click(screen.getByRole('button', { name: '关闭 管理员管理' }));
    fireEvent.click(within(mainNav).getByRole('link', { name: '管理员管理' }));
    expect(await screen.findByText('alice')).toBeInTheDocument();
    expect(screen.getByLabelText('按用户名筛选')).toHaveValue('');
    expect(screen.getByRole('combobox', { name: '每页条数' })).toHaveTextContent('20');

    // 5. 登录日志页：打开范围选择器点击快捷范围「今天」不自动请求 -> 点「查询」发送带时区整秒 ISO 8601
    fireEvent.click(within(mainNav).getByRole('button', { name: '运维管理' }));
    fireEvent.click(await within(mainNav).findByRole('link', { name: '登录日志' }));
    expect(await screen.findByText('superadmin')).toBeInTheDocument();
    const loginUrlsBeforePreset = requestedUrls.filter((u) => u.startsWith('/api/v1/ops/login-logs')).length;

    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.click(await screen.findByRole('button', { name: '今天' }));
    // 快捷选择仅改草稿，不自动发请求
    expect(requestedUrls.filter((u) => u.startsWith('/api/v1/ops/login-logs'))).toHaveLength(
      loginUrlsBeforePreset
    );

    const savedRangeText = screen.getByRole('button', { name: /日期时间范围/ }).textContent ?? '';
    expect(savedRangeText).toMatch(/^\d{4}-\d{2}-\d{2} 00:00:00 ~ \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() => {
      const loginUrls = requestedUrls.filter((u) => u.startsWith('/api/v1/ops/login-logs'));
      const latest = loginUrls[loginUrls.length - 1] ?? '';
      expect(latest).toContain('start_time=');
      expect(latest).toContain('end_time=');
      const params = new URLSearchParams(latest.split('?')[1] ?? '');
      // 必须为带明确时区偏移的整秒 ISO 8601（不含毫秒小数）
      expect(params.get('start_time')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
      expect(params.get('end_time')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    });

    // 切到操作日志页再返回登录日志页：具体时间范围完整保留，不自动滚动
    fireEvent.click(within(mainNav).getByRole('link', { name: '操作日志' }));
    expect(await screen.findByText('暂无操作日志')).toBeInTheDocument();
    fireEvent.click(within(tablist).getByRole('tab', { name: '登录日志' }));
    expect(await screen.findByText('superadmin')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /日期时间范围/ })).toHaveTextContent(savedRangeText);
  });

  it('clears optional form selects to explicit null while forbidding clear on non-super-admin disabled fields and button required fields', async () => {
    // 1. UserFormDialog：清除所属部门后提交显式 dept_id: null
    let capturedUserPayload: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/system/users/10' && init?.method === 'PUT') {
        capturedUserPayload = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        return Promise.resolve(
          okEnvelope({
            id: '10',
            username: 'alice',
            nickname: '爱丽丝',
            dept_id: null,
            dept_name: null,
            status: 1,
            is_super_admin: false,
            roles: [],
            email: null,
            phone: null,
            remark: '',
            last_login_at: null,
            created_at: '2026-12-08T08:00:00+08:00',
          })
        );
      }
      return Promise.resolve(okEnvelope([]));
    }) as typeof fetch;

    render(
      <AppProviders queryClient={new QueryClient()} disableAutoHydrate>
        <UserFormDialog
          open
          editingUser={{
            id: '10',
            username: 'alice',
            nickname: '爱丽丝',
            dept_id: '1',
            dept_name: '总公司',
            status: 1,
            is_super_admin: false,
            roles: [],
            email: null,
            phone: null,
            remark: '',
            last_login_at: null,
            last_login_ip: null,
            created_at: '2026-12-08T08:00:00+08:00',
            updated_at: '2026-12-08T08:00:00+08:00',
          }}
          deptOptions={[{ id: '1', parent_id: null, name: '总公司', sort: 1, children: [] }]}
          roleOptions={[]}
          onOpenChange={() => {}}
          onSaved={() => {}}
        />
      </AppProviders>
    );

    fireEvent.click(screen.getByRole('button', { name: '清除所属部门' }));
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(capturedUserPayload).not.toBeNull());
    expect(capturedUserPayload?.['dept_id']).toBeNull();
    cleanup();

    // 2. MenuFormDialog（非超管 canManageAuthorization=false）：授权字段（上级/权限码）禁用且绝不显示清除按钮，图标仍可清除
    const editingPageMenu = {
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
    const sampleTree = [
      {
        id: '1',
        parent_id: null,
        code: 'system',
        type: 1 as const,
        title: '系统管理',
        icon: 'Settings',
        route_path: null,
        permission_code: null,
        sort: 10,
        visible: true,
        status: 1 as const,
        created_at: '2026-12-08T08:00:00+08:00',
        updated_at: '2026-12-08T08:00:00+08:00',
        children: [editingPageMenu],
      },
    ];

    render(
      <AppProviders queryClient={new QueryClient()} disableAutoHydrate>
        <MenuFormDialog
          open
          editingMenu={editingPageMenu}
          menuTree={sampleTree}
          permissionOptions={[{ code: 'system:user:list', module: 'system' }]}
          canManageAuthorization={false}
          onOpenChange={() => {}}
          onSaved={() => {}}
        />
      </AppProviders>
    );

    expect(screen.queryByRole('button', { name: '清除上级菜单' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清空权限选择' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除菜单图标' })).toBeInTheDocument();
    cleanup();

    // 3. MenuFormDialog（超管编辑按钮节点 type=3）：条件必选的上级页面菜单与权限码绝不提供清除入口
    render(
      <AppProviders queryClient={new QueryClient()} disableAutoHydrate>
        <MenuFormDialog
          open
          editingMenu={{
            ...editingPageMenu,
            id: '3',
            parent_id: '2',
            code: 'system.users.list',
            type: 3,
            title: '查询管理员',
            icon: null,
            route_path: null,
            permission_code: 'system:user:list',
            visible: false,
          }}
          menuTree={sampleTree}
          permissionOptions={[{ code: 'system:user:list', module: 'system' }]}
          canManageAuthorization
          onOpenChange={() => {}}
          onSaved={() => {}}
        />
      </AppProviders>
    );

    expect(screen.queryByRole('button', { name: '清除上级菜单' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清空权限选择' })).not.toBeInTheDocument();
  });

  it('aborts in-flight read-only query, stops inactive page queries, hides open detail modal on tab switch, and restores list state without reopening modal on return', async () => {
    const user = userEvent.setup();
    let detailSignal: AbortSignal | undefined;
    let opListFetchCount = 0;

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.startsWith('/api/v1/ops/operation-logs/9001')) {
        detailSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }

      if (url.startsWith('/api/v1/ops/operation-logs')) {
        opListFetchCount += 1;
        return Promise.resolve(
          okEnvelope({
            items: [
              {
                id: '9001',
                user_id: '1',
                username: 'alice',
                nickname: 'Alice',
                method: 'PUT',
                path: '/api/v1/auth/profile',
                route_name: 'system.auth.profile.update',
                permission_code: null,
                action_label: '修改个人资料',
                http_status: 200,
                response_code: 0,
                duration_ms: 12,
                client_ip: '127.0.0.1',
                request_id: 'req-op-9001',
                created_at: '2026-12-13T10:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          })
        );
      }

      if (url.startsWith('/api/v1/ops/login-logs')) {
        return Promise.resolve(
          okEnvelope({
            items: [],
            total: 0,
            page: 1,
            page_size: 20,
          })
        );
      }

      return Promise.resolve(okEnvelope(null));
    }) as typeof fetch;

    const registry = createModuleRegistry(appModules);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <AppProviders
        queryClient={queryClient}
        initialSession={{ token: 'tok-inactive-side-effects', user: makeFullSuperUser() }}
      >
        <MemoryRouter initialEntries={['/ops/login-logs']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 先打开登录日志与操作日志两个标签
    expect(await screen.findByText('暂无登录日志')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '操作日志' }));

    // 1. 在操作日志页应用筛选条件「alice」，并打开详情弹窗挂起只读详情请求
    expect(await screen.findByText('修改个人资料')).toBeInTheDocument();
    const usernameInput = screen.getByLabelText('操作人');
    await user.type(usernameInput, 'alice');
    await user.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() => expect(opListFetchCount).toBeGreaterThanOrEqual(2));

    await user.click(screen.getByRole('button', { name: '详情' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(detailSignal).toBeDefined());
    expect(detailSignal?.aborted).toBe(false);

    const opListFetchesBeforeLeave = opListFetchCount;

    // 2. 切回「登录日志」标签（模拟在打开详情弹窗期间切换标签离开原页）
    fireEvent.click(screen.getByRole('tab', { name: '登录日志', hidden: true }));
    expect(await screen.findByText('暂无登录日志')).toBeInTheDocument();

    // 断言：原页挂起只读请求被主动取消、原详情弹窗不再出现在新页、非活动页停止继续查询
    expect(detailSignal?.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opListFetchCount).toBe(opListFetchesBeforeLeave);

    // 3. 切回「操作日志」标签：恢复已应用的列表筛选状态，且原详情弹窗不自动重开
    await user.click(screen.getByRole('tab', { name: '操作日志' }));
    expect(await screen.findByText('修改个人资料')).toBeInTheDocument();
    expect(screen.getByLabelText('操作人')).toHaveValue('alice');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
