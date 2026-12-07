import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { mapBackendAuthUser, type AuthUser } from '@/common/auth/AuthProvider';
import { createModuleRegistry } from '@/common/module/registry';
import { systemModule } from '@/modules/system';

function okEnvelope<T>(data: T, requestId = 'req-role'): Response {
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

describe('AuthProvider dataScope mapping & RolesPage full interaction suite', () => {
  it('maps backend data_scope with 64-bit string deptIds fidelity in mapBackendAuthUser', () => {
    const mapped = mapBackendAuthUser({
      id: '9007199254740993',
      username: 'mgr',
      is_super_admin: false,
      permissions: ['system:user:list'],
      data_scope: {
        all: false,
        self_only: false,
        dept_ids: ['9007199254740993', 2],
      },
      menus: [],
    });

    expect(mapped.dataScope).toEqual({
      all: false,
      selfOnly: false,
      deptIds: ['9007199254740993', '2'],
    });
  });

  it('RolesPage handles error->retry->empty, race-safe filtering, permission hiding, 5-tier custom dept tree + 64-bit string IDs, 422 backfill, submit lock, and delete 409', async () => {
    const user = userEvent.setup();
    const BIG_MENU_ID = '9007199254740993';
    const BIG_DEPT_ID = '9007199254740995';

    const abortedUrls: string[] = [];
    let initialCalls = 0;
    let createCalls = 0;
    let resolveSlowList!: (res: Response) => void;
    let resolveCreate!: (res: Response) => void;
    const capturedCreates: Array<Record<string, unknown>> = [];
    const capturedUpdate: { body: Record<string, unknown> | null } = { body: null };

    const sampleRole = {
      id: 10,
      code: 'rd_mgr',
      name: '研发主管',
      data_scope: 2,
      sort: 10,
      status: 1,
      remark: '负责研发',
      created_at: '2026-12-06T09:00:00+08:00',
      updated_at: '2026-12-06T09:00:00+08:00',
    };

    globalThis.fetch = vi.fn((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          abortedUrls.push(url);
        });
      }

      if (url.includes('/api/v1/system/roles/grant-options') && method === 'GET') {
        return Promise.resolve(
          okEnvelope([
            {
              id: BIG_MENU_ID,
              parent_id: null,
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
          ])
        );
      }

      if (url.includes('/api/v1/system/depts/options') && method === 'GET') {
        return Promise.resolve(
          okEnvelope([
            { id: BIG_DEPT_ID, parent_id: null, name: '研发总院', sort: 1, children: [] },
          ])
        );
      }

      if (url.includes('/api/v1/system/roles/10') && method === 'GET') {
        return Promise.resolve(
          okEnvelope({
            ...sampleRole,
            data_scope: 5,
            menu_ids: [BIG_MENU_ID],
            dept_ids: [BIG_DEPT_ID],
          })
        );
      }

      if (url.includes('/api/v1/system/roles/10') && method === 'PUT') {
        capturedUpdate.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return Promise.resolve(
          okEnvelope({
            ...sampleRole,
            name: '研发主管(已更新)',
            data_scope: 5,
            menu_ids: [BIG_MENU_ID],
            dept_ids: [BIG_DEPT_ID],
          })
        );
      }

      if (url.includes('/api/v1/system/roles/10') && method === 'DELETE') {
        return Promise.resolve(
          errorEnvelope(409, 'Cannot delete a role that is currently assigned to administrators')
        );
      }

      if (url.includes('/api/v1/system/roles') && method === 'POST') {
        createCalls += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedCreates.push(body);
        if (createCalls === 1) {
          return Promise.resolve(
            errorEnvelope(422, 'Validation failed', { code: ['角色编码不符合业务约束'] })
          );
        }
        return new Promise<Response>((resolve) => {
          resolveCreate = resolve;
        });
      }

      if (url.includes('code=slow')) {
        return new Promise<Response>((resolve) => {
          resolveSlowList = resolve;
        });
      }

      if (url.includes('code=fast')) {
        return Promise.resolve(
          okEnvelope({ items: [sampleRole], total: 1, page: 1, page_size: 20 })
        );
      }

      initialCalls += 1;
      if (initialCalls === 1) {
        return Promise.resolve(errorEnvelope(500, 'Role list failed'));
      }
      return Promise.resolve(okEnvelope({ items: [], total: 0, page: 1, page_size: 20 }));
    }) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);
    const fetchCurrentUser = vi.fn(
      async (): Promise<AuthUser> => ({
        id: '1',
        username: 'admin',
        permissions: [],
        isSuperAdmin: true,
        menus: [],
      })
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    render(
      <AppProviders
        queryClient={queryClient}
        fetchCurrentUser={fetchCurrentUser}
        initialSession={{
          token: 'role-admin-tok',
          user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true, menus: [] },
        }}
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 1. 500 错误态 -> 重试恢复空态
    expect(await screen.findByText('加载角色列表失败')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('暂无角色数据')).toBeInTheDocument();

    // 2. 筛选竞态：slow 被取消、fast 胜出
    const codeFilter = screen.getByLabelText('按角色编码筛选');
    await user.type(codeFilter, 'slow');
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      expect(typeof resolveSlowList).toBe('function');
    });

    await user.clear(codeFilter);
    await user.type(codeFilter, 'fast');
    await user.click(screen.getByRole('button', { name: /查询/ }));

    expect(await screen.findByText('研发主管')).toBeInTheDocument();
    expect(abortedUrls.some((u) => u.includes('code=slow'))).toBe(true);
    resolveSlowList(okEnvelope({ items: [{ ...sampleRole, id: 99, name: '过时角色' }], total: 1, page: 1, page_size: 20 }));

    // 3. 新建角色：切换为「自定义部门(5)」联动展示自定义部门树、勾选 64 位超大 ID、首次 422 回填、再次提交防重与 ESC 锁
    await user.click(screen.getByRole('button', { name: /新建角色/ }));
    await user.type(await screen.findByLabelText('角色编码 (code)'), 'custom_rd');
    await user.type(screen.getByLabelText('角色名称'), '自定义研发');

    // 勾选 64 位菜单节点
    await user.click(await screen.findByRole('checkbox', { name: /管理员管理/ }));

    // 切换 data_scope = 5（自定义部门）-> 展示自定义部门树并勾选 64 位部门节点
    await user.click(screen.getByLabelText('数据权限范围'));
    await user.click(await screen.findByRole('option', { name: '自定义部门' }));
    await user.click(await screen.findByRole('checkbox', { name: '研发总院' }));

    // 第 1 次提交触发 422 字段回填
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    expect(await screen.findByText('角色编码不符合业务约束')).toBeInTheDocument();

    // 第 2 次连点提交 + ESC 验证防重与锁关闭 + 64 位十进制字符串 ID 保真
    const submitBtn = screen.getByRole('button', { name: '确认创建' });
    await user.click(submitBtn);
    await user.click(submitBtn);
    await user.keyboard('{Escape}');
    expect(createCalls).toBe(2);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(capturedCreates[1]?.menu_ids).toEqual([BIG_MENU_ID]);
    expect(capturedCreates[1]?.dept_ids).toEqual([BIG_DEPT_ID]);

    resolveCreate(
      okEnvelope({ ...sampleRole, id: 11, code: 'custom_rd', name: '自定义研发', data_scope: 5, menu_ids: [BIG_MENU_ID], dept_ids: [BIG_DEPT_ID] })
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['system', 'roles'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['system', 'users'] });
    expect(fetchCurrentUser).toHaveBeenCalledTimes(1);

    // 4. 编辑授权：拉取详情回显既有 64 位 menu_ids / dept_ids、code 禁用只读，提交 PUT 不含 code
    await user.click(screen.getByRole('button', { name: '操作 研发主管' }));
    await user.click(await screen.findByRole('menuitem', { name: '编辑授权' }));

    const editCodeInput = await screen.findByLabelText('角色编码 (code)');
    expect(editCodeInput).toBeDisabled();
    expect(editCodeInput).toHaveValue('rd_mgr');
    expect(screen.getByRole('checkbox', { name: /管理员管理/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '研发总院' })).toBeChecked();

    const editNameInput = screen.getByLabelText('角色名称');
    await user.clear(editNameInput);
    await user.type(editNameInput, '研发主管(已更新)');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(capturedUpdate.body?.code).toBeUndefined();
    expect(capturedUpdate.body?.name).toBe('研发主管(已更新)');
    expect(capturedUpdate.body?.menu_ids).toEqual([BIG_MENU_ID]);
    expect(capturedUpdate.body?.dept_ids).toEqual([BIG_DEPT_ID]);

    // 5. 删除已绑定用户的角色遇 409 留在确认框清晰提示
    await user.click(screen.getByRole('button', { name: '操作 研发主管' }));
    await user.click(await screen.findByRole('menuitem', { name: '删除' }));
    await user.click(await screen.findByRole('button', { name: '确认删除' }));
    expect(
      await screen.findByText('Cannot delete a role that is currently assigned to administrators')
    ).toBeInTheDocument();
  });

  it('hides create and row actions on RolesPage when user only holds system:role:list', async () => {
    globalThis.fetch = vi.fn(async () =>
      okEnvelope({
        items: [
          {
            id: 1,
            code: 'viewer',
            name: '只读角色',
            data_scope: 4,
            sort: 0,
            status: 1,
            remark: '',
            created_at: null,
            updated_at: null,
          },
        ],
        total: 1,
        page: 1,
        page_size: 20,
      })
    ) as typeof fetch;

    const registry = createModuleRegistry([systemModule]);
    render(
      <AppProviders
        initialSession={{
          token: 'role-ro-tok',
          user: {
            id: '4',
            username: 'ro',
            permissions: ['system:role:list'],
            isSuperAdmin: false,
            menus: [],
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('只读角色')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新建角色/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '操作 只读角色' })).not.toBeInTheDocument();
  });
});

describe('UsersPage multi-role binding, role filter, disabled role preservation, and 64-bit role_ids fidelity', () => {
  it('consumes /roles/options without system:role:list, filters by role_id, preserves disabled bound role, and submits 64-bit role_ids strings', async () => {
    const user = userEvent.setup();
    const BIG_ROLE_ID = '9007199254740997';
    const userUrls: string[] = [];
    const capturedUpdate: { body: Record<string, unknown> | null } = { body: null };

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/v1/system/depts/options')) {
        return okEnvelope([]);
      }
      if (url.includes('/api/v1/system/roles/options')) {
        return okEnvelope([
          { id: BIG_ROLE_ID, code: 'rd_big', name: '超大研发角', data_scope: 2 },
        ]);
      }
      if (url.includes('/api/v1/system/users/8') && method === 'PUT') {
        capturedUpdate.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return okEnvelope({
          id: 8,
          username: 'dev_multi',
          nickname: '多角色同学',
          email: null,
          phone: null,
          dept_id: null,
          dept_name: null,
          role_ids: ['55', BIG_ROLE_ID],
          roles: [
            { id: '55', code: 'legacy_off', name: '历史禁用角', data_scope: 4, status: 0 },
            { id: BIG_ROLE_ID, code: 'rd_big', name: '超大研发角', data_scope: 2, status: 1 },
          ],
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
        userUrls.push(url);
        return okEnvelope({
          items: [
            {
              id: 8,
              username: 'dev_multi',
              nickname: '多角色同学',
              email: null,
              phone: null,
              dept_id: null,
              dept_name: null,
              role_ids: ['55'],
              roles: [
                { id: '55', code: 'legacy_off', name: '历史禁用角', data_scope: 4, status: 0 },
              ],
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
          token: 'user-role-tok',
          user: {
            id: '2',
            username: 'usermgr',
            // 故意不给 system:role:list 权限，验证仍能正常消费 /roles/options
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

    expect(await screen.findByText('历史禁用角')).toBeInTheDocument();

    // 按角色筛选下拉选择超大研发角并点击搜索
    await user.click(screen.getByLabelText('按角色筛选'));
    await user.click(await screen.findByRole('option', { name: '超大研发角' }));
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      expect(userUrls.some((u) => u.includes(`role_id=${BIG_ROLE_ID}`))).toBe(true);
    });

    // 打开编辑弹窗：已禁用原角色保持勾选显示「(已禁用)」，再额外勾选 64 位启用角色并保存
    await user.click(screen.getByRole('button', { name: '操作 dev_multi' }));
    await user.click(await screen.findByRole('menuitem', { name: '编辑' }));

    const legacyCheckbox = await screen.findByRole('checkbox', { name: /历史禁用角.*\(已禁用\)/ });
    expect(legacyCheckbox).toBeChecked();

    const bigCheckbox = screen.getByRole('checkbox', { name: /超大研发角/ });
    await user.click(bigCheckbox);

    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(capturedUpdate.body?.role_ids).toEqual(['55', BIG_ROLE_ID]);
  });
});
