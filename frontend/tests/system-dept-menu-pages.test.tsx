import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import type { AuthUser } from '@/common/auth/AuthProvider';
import { ApiError } from '@/common/http/errors';
import { createModuleRegistry } from '@/common/module/registry';
import { systemModule } from '@/modules/system';

function okEnvelope<T>(data: T, requestId = 'req-dept-menu'): Response {
  return new Response(JSON.stringify({ code: 0, msg: 'ok', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
  });
}

function errorEnvelope(
  status: number,
  msg: string,
  errors?: Record<string, string[]>
): Response {
  return new Response(
    JSON.stringify({ code: status * 100, msg, data: null, ...(errors ? { errors } : {}) }),
    {
      status,
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': `req-${String(status)}` },
    }
  );
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('DeptsPage: tree interactions, permission hiding, submit lock, 422/409 handling, and cache invalidation', () => {
  it('renders tree, collapses/expands, enforces permission guard, locks during submit, and invalidates user/option caches + refreshes current deptName', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(['system', 'users', 'cached-probe'], { stale: true });

    let resolveUpdate!: (res: Response) => void;
    let updateCalls = 0;

    const deptTreeData = [
      {
        id: 1,
        parent_id: null,
        ancestors: '/',
        name: '总公司',
        sort: 0,
        status: 1,
        remark: '总部',
        created_at: '2026-12-06T08:00:00+08:00',
        updated_at: '2026-12-06T08:00:00+08:00',
        children: [
          {
            id: 2,
            parent_id: 1,
            ancestors: '/1/',
            name: '研发中心',
            sort: 1,
            status: 0,
            remark: '技术部',
            created_at: '2026-12-06T08:00:00+08:00',
            updated_at: '2026-12-06T08:00:00+08:00',
            children: [],
          },
        ],
      },
    ];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/v1/system/depts/1') && method === 'PUT') {
        updateCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveUpdate = resolve;
        });
      }
      if (url.includes('/api/v1/system/depts/1') && method === 'DELETE') {
        return errorEnvelope(409, 'Cannot delete a department that still has sub-departments');
      }
      if (url.includes('/api/v1/system/depts') && method === 'GET') {
        return okEnvelope(deptTreeData);
      }
      return okEnvelope([]);
    }) as typeof fetch;

    const fetchCurrentUser = vi.fn(
      async (): Promise<AuthUser> => ({
        id: '1',
        username: 'admin',
        nickname: '总管',
        deptId: '1',
        deptName: '总公司（更名）',
        permissions: [],
        isSuperAdmin: true,
        menus: [],
      })
    );

    const registry = createModuleRegistry([systemModule]);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    render(
      <AppProviders
        queryClient={queryClient}
        fetchCurrentUser={fetchCurrentUser}
        initialSession={{
          token: 'super-tok',
          user: {
            id: '1',
            username: 'admin',
            nickname: '总管',
            deptId: '1',
            deptName: '总公司',
            permissions: [],
            isSuperAdmin: true,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/depts']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('总公司')).toBeInTheDocument();
    expect(screen.getByText('研发中心')).toBeInTheDocument();
    // 禁用态 Badge 统一采用 destructive 红色警示样式
    expect(screen.getByText('禁用').className).toContain('text-destructive');

    // 收起与展开节点
    await user.click(screen.getByRole('button', { name: '收起 总公司' }));
    expect(screen.queryByText('研发中心')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '展开 总公司' }));
    expect(screen.getByText('研发中心')).toBeInTheDocument();

    // 打开编辑弹窗修改当前用户所属部门，提交期间防重复提交且阻止 ESC 关闭
    await user.click(screen.getByRole('button', { name: '操作 总公司' }));
    await user.click(await screen.findByRole('menuitem', { name: '编辑' }));

    const nameInput = await screen.findByLabelText('部门名称');
    await user.clear(nameInput);
    await user.type(nameInput, '总公司（更名）');

    const submitBtn = screen.getByRole('button', { name: '保存修改' });
    await user.click(submitBtn);
    await user.click(submitBtn);
    await user.keyboard('{Escape}');

    expect(updateCalls).toBe(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    resolveUpdate(okEnvelope({ ...deptTreeData[0], name: '总公司（更名）' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // 联动失效 depts 与 users 查询缓存，并因编辑了当前用户归属部门触发 refreshUser()
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['system', 'depts'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['system', 'users'] });
    expect(fetchCurrentUser).toHaveBeenCalledTimes(1);

    // 确认删除有子部门的根部门：409 冲突展示在确认框中
    await user.click(screen.getByRole('button', { name: '操作 总公司' }));
    await user.click(await screen.findByRole('menuitem', { name: '删除' }));
    await user.click(await screen.findByRole('button', { name: '确认删除' }));
    expect(
      await screen.findByText('Cannot delete a department that still has sub-departments')
    ).toBeInTheDocument();
  });

  it('hides create and row actions when user only holds system:dept:list', async () => {
    globalThis.fetch = vi.fn(async () =>
      okEnvelope([
        {
          id: 1,
          parent_id: null,
          ancestors: '/',
          name: '总公司',
          sort: 0,
          status: 1,
          remark: '',
          created_at: null,
          updated_at: null,
          children: [],
        },
      ])
    ) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);
    render(
      <AppProviders
        initialSession={{
          token: 'readonly-tok',
          user: {
            id: '2',
            username: 'viewer',
            permissions: ['system:dept:list'],
            isSuperAdmin: false,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/depts']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('总公司')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新建部门/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '操作 总公司' })).not.toBeInTheDocument();
  });
});

describe('MenusPage: type-linked form, immutable code, permission-options, and refreshUser() failure degradation', () => {
  it('renders menu tree, locks code on edit, consumes permission-options, and degrades gracefully when refreshUser() fails after save', async () => {
    const user = userEvent.setup();
    const menuTree = [
      {
        id: 1,
        parent_id: null,
        code: 'system',
        type: 1,
        title: '系统管理',
        icon: 'Settings',
        route_path: null,
        permission_code: null,
        sort: 10,
        visible: true,
        status: 1,
        created_at: null,
        updated_at: null,
        children: [
          {
            id: 2,
            parent_id: 1,
            code: 'system.users',
            type: 2,
            title: '管理员管理',
            icon: 'Users',
            route_path: '/system/users',
            permission_code: 'system:user:list',
            sort: 10,
            visible: true,
            status: 0,
            created_at: null,
            updated_at: null,
            children: [],
          },
        ],
      },
    ];

    const capturedMenuUpdate: { body: Record<string, unknown> | null } = { body: null };
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/v1/system/menus/permission-options')) {
        return okEnvelope([
          { code: 'system:user:list', module: 'system' },
          { code: 'system:menu:list', module: 'system' },
        ]);
      }
      if (url.includes('/api/v1/system/menus/2') && method === 'PUT') {
        capturedMenuUpdate.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return okEnvelope({ ...menuTree[0]!.children[0], title: '账号管理' });
      }
      if (url.includes('/api/v1/system/menus') && method === 'GET') {
        return okEnvelope(menuTree);
      }
      return okEnvelope([]);
    }) as typeof fetch;

    // 模拟保存成功后 refreshUser() 遇 503：必须保留已保存态不误踢下线
    const fetchCurrentUser = vi.fn(async () => {
      throw new ApiError('Service Unavailable', 503, 50300, 'req-503');
    });

    const registry = createModuleRegistry([systemModule]);
    render(
      <AppProviders
        fetchCurrentUser={fetchCurrentUser}
        initialSession={{
          token: 'super-tok',
          user: {
            id: '1',
            username: 'admin',
            permissions: [],
            isSuperAdmin: true,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/menus']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('系统管理')).toBeInTheDocument();
    expect(screen.getByText('管理员管理')).toBeInTheDocument();
    expect(screen.getByText('禁用').className).toContain('text-destructive');

    await user.click(screen.getByRole('button', { name: '操作 管理员管理' }));
    await user.click(await screen.findByRole('menuitem', { name: '编辑' }));

    // code 字段编辑态必须禁用只读
    const codeInput = await screen.findByLabelText('稳定标识 (code)');
    expect(codeInput).toBeDisabled();
    expect(codeInput).toHaveValue('system.users');

    const titleInput = screen.getByLabelText('显示标题');
    await user.clear(titleInput);
    await user.type(titleInput, '账号管理');

    await user.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(capturedMenuUpdate.body).not.toBeNull();
    expect(capturedMenuUpdate.body?.title).toBe('账号管理');
    // 提交体不含 code 字段
    expect(capturedMenuUpdate.body?.code).toBeUndefined();
    expect(fetchCurrentUser).toHaveBeenCalledTimes(1);
    // 仍停留在菜单管理页，未被误踢至登录页
    expect(screen.getByLabelText('按菜单标题筛选')).toBeInTheDocument();
  });

  it('links form fields by node type, pre-fills permission from registered route, warns on unregistered path, enforces double-submit lock, and hides controls when read-only', async () => {
    const user = userEvent.setup();
    const menuTree = [
      {
        id: 1,
        parent_id: null,
        code: 'system',
        type: 1,
        title: '系统管理',
        icon: 'Settings',
        route_path: null,
        permission_code: null,
        sort: 10,
        visible: true,
        status: 1,
        created_at: null,
        updated_at: null,
        children: [
          {
            id: 2,
            parent_id: 1,
            code: 'system.users',
            type: 2,
            title: '管理员管理',
            icon: 'Users',
            route_path: '/system/users',
            permission_code: 'system:user:list',
            sort: 10,
            visible: true,
            status: 1,
            created_at: null,
            updated_at: null,
            children: [],
          },
        ],
      },
    ];

    let createCalls = 0;
    let resolveCreate!: (res: Response) => void;
    const capturedCreate: { body: Record<string, unknown> | null } = { body: null };

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/v1/system/menus/permission-options')) {
        return okEnvelope([
          { code: 'system:user:list', module: 'system' },
          { code: 'system:dept:list', module: 'system' },
          { code: 'system:menu:list', module: 'system' },
        ]);
      }
      if (url.includes('/api/v1/system/menus') && method === 'POST') {
        createCalls += 1;
        capturedCreate.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Promise<Response>((resolve) => {
          resolveCreate = resolve;
        });
      }
      if (url.includes('/api/v1/system/menus') && method === 'GET') {
        return okEnvelope(menuTree);
      }
      return okEnvelope([]);
    }) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);

    // 1. 仅持有 system:menu:list 时隐藏「新建菜单」与行级操作按钮
    const { unmount } = render(
      <AppProviders
        initialSession={{
          token: 'menu-readonly-tok',
          user: {
            id: '3',
            username: 'menuviewer',
            permissions: ['system:menu:list'],
            isSuperAdmin: false,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/menus']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('系统管理')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新建菜单/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /一键同步菜单/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '操作 系统管理' })).not.toBeInTheDocument();
    unmount();

    // 2. 拥有写权限：验证新建弹窗类型切换、已注册路由预填权限、未注册路径 404 告警及提交防重锁
    render(
      <AppProviders
        fetchCurrentUser={async () => ({
          id: '1',
          username: 'admin',
          permissions: [],
          isSuperAdmin: true,
          menus: [],
        })}
        initialSession={{
          token: 'menu-admin-tok',
          user: {
            id: '1',
            username: 'admin',
            permissions: [],
            isSuperAdmin: true,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/menus']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.click(await screen.findByRole('button', { name: /新建菜单/ }));

    // 默认 type=2（页面菜单）：输入未注册路径显示 404 预警提示
    const routePathInput = await screen.findByLabelText('路由路径 (route_path)');
    await user.type(routePathInput, '/unknown/custom');
    expect(
      await screen.findByText(/该路径尚未在前端模块路由表注册/)
    ).toBeInTheDocument();

    // 通过「快速绑定已注册前端路由」选择部门管理（/system/depts）：自动回填路径并预填 system:dept:list 且告警消失
    await user.click(screen.getByLabelText('快速绑定已注册前端路由'));
    await user.click(await screen.findByRole('option', { name: '部门管理 (/system/depts)' }));
    expect(routePathInput).toHaveValue('/system/depts');
    // 编程式 setValue 回填后清除按钮显隐与真实字段值同步
    expect(screen.getByRole('button', { name: '清除路由路径' })).toBeInTheDocument();
    expect(screen.queryByText(/该路径尚未在前端模块路由表注册/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/绑定权限码/)).toHaveTextContent('system:dept:list');

    // 切换为「目录」：路由路径与权限码字段立即隐藏
    await user.click(screen.getByLabelText('节点类型'));
    await user.click(await screen.findByRole('option', { name: '目录' }));
    expect(screen.queryByLabelText('路由路径 (route_path)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/绑定权限码/)).not.toBeInTheDocument();

    // 切换为「按钮 / 接口权限」：图标与侧边栏可见隐藏，父节点标签变为「所属页面菜单」
    await user.click(screen.getByLabelText('节点类型'));
    await user.click(await screen.findByRole('option', { name: '按钮 / 接口权限' }));
    expect(screen.queryByLabelText('白名单图标')).not.toBeInTheDocument();
    expect(screen.getByLabelText('所属页面菜单')).toBeInTheDocument();

    // 切回「目录」填写合法表单并连点两次提交 + ESC 验证防重与关闭锁
    await user.click(screen.getByLabelText('节点类型'));
    await user.click(await screen.findByRole('option', { name: '目录' }));
    await user.type(screen.getByLabelText('稳定标识 (code)'), 'ops.root');
    await user.type(screen.getByLabelText('显示标题'), '运维中心');

    const createBtn = screen.getByRole('button', { name: '确认创建' });
    await user.click(createBtn);
    await user.click(createBtn);
    await user.keyboard('{Escape}');

    expect(createCalls).toBe(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(capturedCreate.body?.code).toBe('ops.root');
    expect(capturedCreate.body?.type).toBe(1);

    resolveCreate(
      okEnvelope({
        id: 10,
        parent_id: null,
        code: 'ops.root',
        type: 1,
        title: '运维中心',
        icon: null,
        route_path: null,
        permission_code: null,
        sort: 0,
        visible: true,
        status: 1,
        created_at: null,
        updated_at: null,
      })
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});

describe('UsersPage department integration without system:dept:list permission', () => {
  it('loads /api/v1/system/depts/options, filters users by dept_id, and preserves disabled original dept when editing other user fields', async () => {
    const user = userEvent.setup();
    const capturedUserUpdate: { body: Record<string, unknown> | null } = { body: null };
    const requestedUserUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/v1/system/depts/options')) {
        return okEnvelope([
          { id: 1, parent_id: null, name: '总公司', sort: 0, children: [] },
        ]);
      }
      if (url.includes('/api/v1/system/users/9') && method === 'PUT') {
        capturedUserUpdate.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return okEnvelope({
          id: 9,
          username: 'legacy_dev',
          nickname: '新昵称',
          email: null,
          phone: null,
          dept_id: 99,
          dept_name: '历史停用部',
          status: 1,
          is_super_admin: false,
          remark: '',
          last_login_at: null,
          last_login_ip: null,
          created_at: null,
          updated_at: null,
        });
      }
      if (url.includes('/api/v1/system/users')) {
        requestedUserUrls.push(url);
        return okEnvelope({
          items: [
            {
              id: 9,
              username: 'legacy_dev',
              nickname: '旧昵称',
              email: null,
              phone: null,
              dept_id: 99,
              dept_name: '历史停用部',
              status: 1,
              is_super_admin: false,
              remark: '',
              last_login_at: null,
              last_login_ip: null,
              created_at: null,
              updated_at: null,
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        });
      }
      return okEnvelope([]);
    }) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);
    render(
      <AppProviders
        initialSession={{
          token: 'user-mgr-tok',
          user: {
            id: '5',
            username: 'usermgr',
            // 故意不给 system:dept:list 权限，验证仍能正常消费 /depts/options
            permissions: ['system:user:list', 'system:user:update'],
            isSuperAdmin: false,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('历史停用部')).toBeInTheDocument();

    // 选择部门下拉「总公司」并搜索，验证真实发出带 dept_id=1 的查询请求
    await user.click(screen.getByLabelText('按部门筛选'));
    await user.click(await screen.findByRole('option', { name: '总公司' }));
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      expect(requestedUserUrls.some((u) => u.includes('dept_id=1'))).toBe(true);
    });

    await user.click(screen.getByRole('button', { name: '操作 legacy_dev' }));
    await user.click(await screen.findByRole('menuitem', { name: '编辑' }));

    // 保留已禁用原部门展示项，仅修改昵称并直接提交
    const deptTrigger = await screen.findByLabelText('所属部门（可选）');
    expect(deptTrigger).toHaveTextContent('历史停用部 (已禁用)');

    const nicknameInput = screen.getByLabelText('昵称');
    await user.clear(nicknameInput);
    await user.type(nicknameInput, '新昵称');

    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(capturedUserUpdate.body?.nickname).toBe('新昵称');
    expect(capturedUserUpdate.body?.dept_id).toBe('99');
  });

  it('preserves 64-bit unsafe integer IDs (> Number.MAX_SAFE_INTEGER) as exact decimal strings across dept, menu, and user forms', async () => {
    const user = userEvent.setup();
    const BIG_ID = '9007199254740993';
    const submittedPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        submittedPayloads.push({ url, body });
        return okEnvelope({ id: '9007199254740999', ...body, children: [] });
      }
      if (url.includes('/api/v1/system/depts/options')) {
        return okEnvelope([{ id: BIG_ID, parent_id: null, name: '超大主键总部', sort: 0, children: [] }]);
      }
      if (url.includes('/api/v1/system/depts')) {
        return okEnvelope([
          {
            id: BIG_ID,
            parent_id: null,
            ancestors: '/',
            name: '超大主键总部',
            sort: 0,
            status: 1,
            remark: '',
            created_at: null,
            updated_at: null,
            children: [],
          },
        ]);
      }
      if (url.includes('/api/v1/system/menus/permission-options')) {
        return okEnvelope([{ code: 'system:user:list', module: 'system' }]);
      }
      if (url.includes('/api/v1/system/menus')) {
        return okEnvelope([
          {
            id: BIG_ID,
            parent_id: null,
            code: 'big.dir',
            type: 1,
            title: '超大主键目录',
            icon: 'Settings',
            route_path: null,
            permission_code: null,
            sort: 1,
            visible: true,
            status: 1,
            created_at: null,
            updated_at: null,
            children: [],
          },
        ]);
      }
      return okEnvelope({ items: [], total: 0, page: 1, page_size: 20 });
    }) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);
    const superSession = {
      token: 'big-id-tok',
      user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true, menus: [] },
    };

    // 1. 部门表单：新增子部门保持 parent_id === '9007199254740993'
    const deptView = render(
      <AppProviders initialSession={superSession}>
        <MemoryRouter initialEntries={['/system/depts']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await user.click(await screen.findByRole('button', { name: '操作 超大主键总部' }));
    await user.click(await screen.findByRole('menuitem', { name: '新增子部门' }));
    await user.type(await screen.findByLabelText('部门名称'), '子部门A');
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    deptView.unmount();

    // 2. 菜单表单：新增子节点保持 parent_id === '9007199254740993'
    const menuView = render(
      <AppProviders initialSession={superSession} fetchCurrentUser={async () => superSession.user}>
        <MemoryRouter initialEntries={['/system/menus']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await user.click(await screen.findByRole('button', { name: '操作 超大主键目录' }));
    await user.click(await screen.findByRole('menuitem', { name: '新增子节点' }));
    await user.type(await screen.findByLabelText('稳定标识 (code)'), 'big.child');
    await user.type(screen.getByLabelText('显示标题'), '大ID子页');
    await user.type(screen.getByLabelText('路由路径 (route_path)'), '/system/users');
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    menuView.unmount();

    // 3. 用户表单：新建用户选择超大主键部门保持 dept_id === '9007199254740993'
    const userView = render(
      <AppProviders initialSession={superSession}>
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );
    await user.click(await screen.findByRole('button', { name: /新建管理员/ }));
    await user.type(await screen.findByLabelText('用户名'), 'big_user');
    await user.type(screen.getByLabelText('初始密码'), 'StrongPass123!');
    await user.type(screen.getByLabelText('昵称'), '大ID用户');
    await user.click(screen.getByLabelText('所属部门（可选）'));
    await user.click(await screen.findByRole('option', { name: '超大主键总部' }));
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    userView.unmount();

    expect(submittedPayloads).toHaveLength(3);
    expect(submittedPayloads[0]?.body.parent_id).toBe(BIG_ID);
    expect(submittedPayloads[1]?.body.parent_id).toBe(BIG_ID);
    expect(submittedPayloads[2]?.body.dept_id).toBe(BIG_ID);
  });
});

describe('DeptsPage & MenusPage: loading/error/retry/empty states, race-safe filtering, backslash route rejection, and 422 field backfill', () => {
  it('DeptsPage handles loading, 500 error->retry, empty state, filter race cancellation, and 422 field error backfill', async () => {
    const user = userEvent.setup();
    const abortedUrls: string[] = [];
    let listCalls = 0;
    let resolveSlowSearch!: (res: Response) => void;

    globalThis.fetch = vi.fn((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          abortedUrls.push(url);
        });
      }

      if (url.includes('/api/v1/system/depts') && method === 'POST') {
        return Promise.resolve(
          errorEnvelope(422, 'Validation failed', {
            name: ['同级部门名称不能包含非法字符'],
          })
        );
      }

      if (url.includes('/api/v1/system/depts') && !url.includes('?')) {
        // 首次主列表请求与 full-tree 请求：先给 500 触发错误态，点击重试后返回空集进入空态
        listCalls += 1;
        if (listCalls <= 2) {
          return Promise.resolve(errorEnvelope(500, 'Dept service error'));
        }
        return Promise.resolve(okEnvelope([]));
      }

      if (url.includes('name=slow')) {
        return new Promise<Response>((resolve) => {
          resolveSlowSearch = resolve;
        });
      }

      if (url.includes('name=fast')) {
        return Promise.resolve(
          okEnvelope([
            {
              id: 20,
              parent_id: null,
              ancestors: '/',
              name: '快速命中部门',
              sort: 0,
              status: 1,
              remark: '',
              created_at: null,
              updated_at: null,
              children: [],
            },
          ])
        );
      }

      return Promise.resolve(okEnvelope([]));
    }) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);
    render(
      <AppProviders
        initialSession={{
          token: 'dept-states-tok',
          user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true, menus: [] },
        }}
      >
        <MemoryRouter initialEntries={['/system/depts']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 1. 500 错误态与重试恢复空态
    expect(await screen.findByText('加载部门树失败')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('暂无匹配的部门')).toBeInTheDocument();

    // 2. 筛选竞态：先发 slow 慢查询，未返回前改查 fast -> slow 被取消且迟到结果绝不覆盖 fast
    const searchInput = screen.getByLabelText('按部门名称筛选');
    await user.type(searchInput, 'slow');
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      expect(typeof resolveSlowSearch).toBe('function');
    });

    await user.clear(searchInput);
    await user.type(searchInput, 'fast');
    await user.click(screen.getByRole('button', { name: /查询/ }));

    expect(await screen.findByText('快速命中部门')).toBeInTheDocument();
    expect(abortedUrls.some((u) => u.includes('name=slow'))).toBe(true);

    resolveSlowSearch(
      okEnvelope([
        {
          id: 19,
          parent_id: null,
          ancestors: '/',
          name: '过时慢结果部门',
          sort: 0,
          status: 1,
          remark: '',
          created_at: null,
          updated_at: null,
          children: [],
        },
      ])
    );
    await waitFor(() => {
      expect(screen.getByText('快速命中部门')).toBeInTheDocument();
      expect(screen.queryByText('过时慢结果部门')).not.toBeInTheDocument();
    });

    // 3. 新建部门返回 HTTP 422 精准回填字段错误且保持弹窗打开
    await user.click(screen.getByRole('button', { name: /新建部门/ }));
    await user.type(await screen.findByLabelText('部门名称'), '测试部');
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    expect(await screen.findByText('同级部门名称不能包含非法字符')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('MenusPage handles 500 error->retry, empty state, filter race cancellation, backslash path rejection, and 422 backfill', async () => {
    const user = userEvent.setup();
    const abortedUrls: string[] = [];
    let listCalls = 0;
    let resolveSlowMenuSearch!: (res: Response) => void;

    globalThis.fetch = vi.fn((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          abortedUrls.push(url);
        });
      }

      if (url.includes('/api/v1/system/menus/permission-options')) {
        return Promise.resolve(okEnvelope([{ code: 'system:menu:list', module: 'system' }]));
      }

      if (url.includes('/api/v1/system/menus') && method === 'POST') {
        return Promise.resolve(
          errorEnvelope(422, 'Validation failed', {
            code: ['菜单标识格式不符合后端约束'],
          })
        );
      }

      if (url.includes('/api/v1/system/menus') && !url.includes('?')) {
        listCalls += 1;
        if (listCalls <= 2) {
          return Promise.resolve(errorEnvelope(500, 'Menu service error'));
        }
        return Promise.resolve(okEnvelope([]));
      }

      if (url.includes('title=slow')) {
        return new Promise<Response>((resolve) => {
          resolveSlowMenuSearch = resolve;
        });
      }

      if (url.includes('title=fast')) {
        return Promise.resolve(
          okEnvelope([
            {
              id: 30,
              parent_id: null,
              code: 'fast.dir',
              type: 1,
              title: '快速命中菜单',
              icon: 'Settings',
              route_path: null,
              permission_code: null,
              sort: 0,
              visible: true,
              status: 1,
              created_at: null,
              updated_at: null,
              children: [],
            },
          ])
        );
      }

      return Promise.resolve(okEnvelope([]));
    }) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);
    render(
      <AppProviders
        initialSession={{
          token: 'menu-states-tok',
          user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true, menus: [] },
        }}
      >
        <MemoryRouter initialEntries={['/system/menus']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 1. 500 错误态 -> 重试恢复空态
    expect(await screen.findByText('加载菜单树失败')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('暂无匹配的菜单节点')).toBeInTheDocument();

    // 2. 筛选竞态取消过期请求
    const titleInput = screen.getByLabelText('按菜单标题筛选');
    await user.type(titleInput, 'slow');
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      expect(typeof resolveSlowMenuSearch).toBe('function');
    });

    await user.clear(titleInput);
    await user.type(titleInput, 'fast');
    await user.click(screen.getByRole('button', { name: /查询/ }));

    expect(await screen.findByText('快速命中菜单')).toBeInTheDocument();
    expect(abortedUrls.some((u) => u.includes('title=slow'))).toBe(true);

    resolveSlowMenuSearch(
      okEnvelope([
        {
          id: 29,
          parent_id: null,
          code: 'stale.dir',
          type: 1,
          title: '过时慢菜单',
          icon: null,
          route_path: null,
          permission_code: null,
          sort: 0,
          visible: true,
          status: 1,
          created_at: null,
          updated_at: null,
          children: [],
        },
      ])
    );
    await waitFor(() => {
      expect(screen.getByText('快速命中菜单')).toBeInTheDocument();
      expect(screen.queryByText('过时慢菜单')).not.toBeInTheDocument();
    });

    // 3. 前端校验拦截反斜杠伪站内路径 /\example.com
    await user.click(screen.getByRole('button', { name: /新建菜单/ }));
    await user.type(await screen.findByLabelText('稳定标识 (code)'), 'evil.path');
    await user.type(screen.getByLabelText('显示标题'), '反斜杠测试');
    const routeInput = screen.getByLabelText('路由路径 (route_path)');
    await user.type(routeInput, '/\\example.com');
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    expect(
      await screen.findByText(/不得含反斜杠或相对跳转/)
    ).toBeInTheDocument();

    // 4. 修正路径为合法路径后，后端返回 HTTP 422 字段级错误精准回填至 code 字段
    await user.clear(routeInput);
    await user.type(routeInput, '/system/menus');
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    expect(await screen.findByText('菜单标识格式不符合后端约束')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('MenusPage supports one-click menu sync dialog (default preserve, reset switch, double-submit lock, error display, and refreshUser)', async () => {
    const user = userEvent.setup();
    const syncBodies: Array<Record<string, unknown>> = [];
    let syncCall = 0;
    let resolvePendingSync!: (res: Response) => void;

    globalThis.fetch = vi.fn((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/v1/system/menus/sync') && method === 'POST') {
        syncCall += 1;
        syncBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        if (syncCall === 1) {
          return Promise.resolve(errorEnvelope(422, 'Menu conflict with manual child node'));
        }
        return new Promise<Response>((resolve) => {
          resolvePendingSync = resolve;
        });
      }
      if (url.includes('/api/v1/system/menus/permission-options')) {
        return Promise.resolve(okEnvelope([]));
      }
      if (url.includes('/api/v1/system/menus')) {
        return Promise.resolve(okEnvelope([]));
      }
      return Promise.resolve(okEnvelope([]));
    }) as typeof fetch;

    const fetchCurrentUser = vi.fn(async (): Promise<AuthUser> => ({
      id: '1',
      username: 'admin',
      permissions: ['system:menu:list', 'system:menu:sync'],
      isSuperAdmin: true,
      menus: [],
    }));

    const registry = createModuleRegistry([systemModule]);
    render(
      <AppProviders
        fetchCurrentUser={fetchCurrentUser}
        initialSession={{
          token: 'sync-tok',
          user: {
            id: '1',
            username: 'admin',
            permissions: ['system:menu:list', 'system:menu:sync'],
            isSuperAdmin: true,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/menus']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 点击「一键同步菜单」打开确认弹窗
    await user.click(await screen.findByRole('button', { name: /一键同步菜单/ }));
    expect(await screen.findByText('一键同步模块菜单')).toBeInTheDocument();

    // 1. 首次默认关闭重置开关触发同步遇 422 冲突：留在弹窗内清晰展示冲突错误
    await user.click(screen.getByRole('button', { name: '开始同步' }));
    expect(await screen.findByText('Menu conflict with manual child node')).toBeInTheDocument();
    expect(syncBodies[0]).toEqual({ reset: false });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // 2. 开启「同时重置自定义展示属性」开关并连点两次提交 + 按 ESC 防重与锁关闭
    await user.click(screen.getByRole('switch', { name: '同时重置自定义展示属性' }));
    const confirmBtn = screen.getByRole('button', { name: '开始同步' });
    await user.click(confirmBtn);
    await user.click(confirmBtn);
    await user.keyboard('{Escape}');

    expect(syncCall).toBe(2);
    expect(syncBodies[1]).toEqual({ reset: true });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // 3. 同步返回 200：关闭弹窗并调用 refreshUser() 同步侧边栏
    resolvePendingSync(okEnvelope({ created: 5, updated: 2, skipped: 15, reset: true }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(fetchCurrentUser).toHaveBeenCalledTimes(1);
  });
});
