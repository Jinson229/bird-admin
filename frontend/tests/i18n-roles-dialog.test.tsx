import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { applyLocaleChange, LOCALE_STORAGE_KEY } from '@/common/i18n';
import { createModuleRegistry } from '@/common/module/registry';
import { systemModule } from '@/modules/system';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ZH_GRANT_TREE = [
  {
    id: '10',
    title: '系统管理',
    display_title: '系统管理',
    permission_code: null,
    route_path: null,
    selectable: false,
    children: [
      {
        id: '11',
        title: '管理员管理',
        display_title: '管理员管理',
        permission_code: 'system:user:list',
        route_path: '/system/users',
        selectable: true,
        children: [],
      },
    ],
  },
];

const EN_GRANT_TREE = [
  {
    id: '10',
    title: '系统管理',
    display_title: 'System',
    permission_code: null,
    route_path: null,
    selectable: false,
    children: [
      {
        id: '11',
        title: '管理员管理',
        display_title: 'Administrators',
        permission_code: 'system:user:list',
        route_path: '/system/users',
        selectable: true,
        children: [],
      },
    ],
  },
];

const DEPT_OPTIONS = [
  { id: '100', parent_id: null, name: '研发中心', sort: 1, children: [] },
];

describe('RolesPage and RoleFormDialog i18n lifecycle stability', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('preserves draft fields, menu_ids, dept_ids, data_scope, and disables save across pending -> error -> retry -> success on create role locale switch', async () => {
    const registry = createModuleRegistry([systemModule]);
    const enGrantDeferred1 = createDeferred<Response>();
    const enGrantDeferred2 = createDeferred<Response>();
    let enGrantCalls = 0;
    const submittedCreatePayloads: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const acceptLang = new Headers(init?.headers).get('Accept-Language') ?? 'zh-CN';

      if (url.includes('/api/v1/system/roles/grant-options')) {
        if (acceptLang === 'zh-CN') {
          return new Response(JSON.stringify({ code: 0, msg: 'ok', data: ZH_GRANT_TREE }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Content-Language': 'zh-CN' },
          });
        }
        enGrantCalls += 1;
        return enGrantCalls === 1 ? enGrantDeferred1.promise : enGrantDeferred2.promise;
      }

      if (url.includes('/api/v1/system/depts/options')) {
        return new Response(JSON.stringify({ code: 0, msg: 'ok', data: DEPT_OPTIONS }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/api/v1/system/roles') && method === 'POST') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        submittedCreatePayloads.push(parsed);
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: { id: '99', ...parsed, created_at: null, updated_at: null },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/system/roles') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: { items: [], total: 0, page: 1, page_size: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ code: 0, msg: 'ok', data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // Only role:list + role:create (NO system:menu:list) to verify independent grant-options permission
    const roleCreator = {
      id: '2',
      username: 'role_admin',
      isSuperAdmin: false,
      permissions: ['system:role:list', 'system:role:create', 'system:user:list'],
      menus: [],
    };

    const user = userEvent.setup();
    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: roleCreator }}
        disableSse
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.click(await screen.findByRole('button', { name: '新建角色' }));
    const dialog = await screen.findByRole('dialog');

    // Fill code, name, select custom dept scope, pick dept and menu
    await user.type(within(dialog).getByLabelText('角色编码 (code)'), 'ops_lead');
    await user.type(within(dialog).getByLabelText('角色名称'), '运维组长');

    await user.click(within(dialog).getByLabelText('数据权限范围'));
    await user.click(await screen.findByRole('option', { name: '自定义部门' }));

    const deptCb = await within(dialog).findByRole('checkbox', { name: '研发中心' });
    await user.click(deptCb);
    expect(deptCb).toBeChecked();

    const menuCb = await within(dialog).findByRole('checkbox', { name: /管理员管理/ });
    // Non-selectable parent node stays disabled (Base UI Checkbox uses aria-disabled="true")
    const parentCb = within(dialog).getByRole('checkbox', { name: '系统管理' });
    expect(parentCb).toHaveAttribute('aria-disabled', 'true');
    await user.click(menuCb);
    expect(menuCb).toBeChecked();

    // Switch to English -> grant-options enters PENDING
    act(() => {
      applyLocaleChange('en-US', { persist: true });
    });

    await waitFor(() => {
      expect(within(dialog).getByText('Loading permission options...')).toBeInTheDocument();
    });
    // Form fields stay intact and Submit button is disabled while options are loading
    expect(within(dialog).getByLabelText('Role Code')).toHaveValue('ops_lead');
    expect(within(dialog).getByLabelText('Role Name')).toHaveValue('运维组长');
    expect(within(dialog).getByRole('button', { name: 'Create' })).toBeDisabled();

    // Grant options request FAILS -> ErrorView inside tree area, form fields still intact, Save still disabled
    await act(async () => {
      enGrantDeferred1.resolve(
        new Response(JSON.stringify({ code: 50000, msg: 'Grant error', data: null }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    expect(await within(dialog).findByText('Failed to load permission options')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Role Code')).toHaveValue('ops_lead');
    expect(within(dialog).getByLabelText('Role Name')).toHaveValue('运维组长');
    expect(within(dialog).getByRole('button', { name: 'Create' })).toBeDisabled();

    // Click Retry -> succeeds with English display_title -> checkboxes stay checked & Save re-enables
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await act(async () => {
      enGrantDeferred2.resolve(
        new Response(JSON.stringify({ code: 0, msg: 'ok', data: EN_GRANT_TREE }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Language': 'en-US' },
        })
      );
    });

    await within(dialog).findByText('Administrators');
    const enMenuCb = within(dialog).getByRole('checkbox', { name: /Administrators/ });
    expect(enMenuCb).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'System' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(within(dialog).getByRole('checkbox', { name: '研发中心' })).toBeChecked();

    const createBtn = within(dialog).getByRole('button', { name: 'Create' });
    expect(createBtn).toBeEnabled();
    await user.click(createBtn);

    await waitFor(() => {
      expect(submittedCreatePayloads.length).toBeGreaterThan(0);
    });
    const createdPayload = submittedCreatePayloads.at(-1);
    expect(createdPayload?.code).toBe('ops_lead');
    expect(createdPayload?.name).toBe('运维组长');
    expect(createdPayload?.data_scope).toBe(5);
    expect(createdPayload?.menu_ids).toEqual(['11']);
    expect(createdPayload?.dept_ids).toEqual(['100']);
  });

  it('does not refetch role detail or reset edited draft on locale switch in edit mode', async () => {
    const registry = createModuleRegistry([systemModule]);
    let detailFetchCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('/api/v1/system/roles/grant-options')) {
        const acceptLang = 'en-US';
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: acceptLang === 'en-US' ? EN_GRANT_TREE : ZH_GRANT_TREE,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/system/depts/options')) {
        return new Response(JSON.stringify({ code: 0, msg: 'ok', data: DEPT_OPTIONS }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/api/v1/system/roles/5')) {
        detailFetchCount += 1;
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              id: '5',
              code: 'editor',
              name: '编辑员',
              data_scope: 5,
              sort: 10,
              status: 1,
              remark: '',
              menu_ids: ['11'],
              dept_ids: ['100'],
              created_at: null,
              updated_at: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/system/roles')) {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              items: [
                {
                  id: '5',
                  code: 'editor',
                  name: '编辑员',
                  data_scope: 5,
                  sort: 10,
                  status: 1,
                  remark: '',
                  created_at: null,
                  updated_at: null,
                },
              ],
              total: 1,
              page: 1,
              page_size: 20,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ code: 0, msg: 'ok', data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const roleAdmin = {
      id: '1',
      username: 'admin',
      isSuperAdmin: true,
      permissions: ['system:role:list', 'system:role:view', 'system:role:update'],
      menus: [],
    };

    const user = userEvent.setup();
    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: roleAdmin }}
        disableSse
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.click(await screen.findByRole('button', { name: '操作 编辑员' }));
    await user.click(await screen.findByRole('menuitem', { name: '编辑授权' }));

    const dialog = await screen.findByRole('dialog');
    const nameInput = await within(dialog).findByLabelText('角色名称');
    expect(nameInput).toHaveValue('编辑员');
    expect(detailFetchCount).toBe(1);

    // Edit role name -> switch to English -> draft stays edited and detail is NOT refetched
    await user.clear(nameInput);
    await user.type(nameInput, '编辑员-草稿');

    act(() => {
      applyLocaleChange('en-US', { persist: true });
    });

    expect(await within(dialog).findByLabelText('Role Name')).toHaveValue('编辑员-草稿');
    expect(detailFetchCount).toBe(1);
    await within(dialog).findByText('Administrators');
    expect(within(dialog).getByRole('checkbox', { name: /Administrators/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: '研发中心' })).toBeChecked();
  });

  it('revalidates client errors on locale switch without overwriting server 422 errors and preserves submit lock when switching locale mid-submit', async () => {
    const registry = createModuleRegistry([systemModule]);
    const putDeferred = createDeferred<Response>();
    let putCall = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/api/v1/system/roles/grant-options')) {
        const acceptLang = new Headers(init?.headers).get('Accept-Language') ?? 'zh-CN';
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: acceptLang === 'en-US' ? EN_GRANT_TREE : ZH_GRANT_TREE,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/system/depts/options')) {
        return new Response(JSON.stringify({ code: 0, msg: 'ok', data: DEPT_OPTIONS }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/api/v1/system/roles/5') && method === 'PUT') {
        putCall += 1;
        if (putCall === 1) {
          // 首次提交返回后端 422 服务端字段错误（remark）
          return new Response(
            JSON.stringify({
              code: 42200,
              msg: '服务端备注冲突',
              data: null,
              errors: { remark: ['服务端备注冲突'] },
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return putDeferred.promise;
      }

      if (url.includes('/api/v1/system/roles/5') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              id: '5',
              code: 'editor',
              name: '编辑员',
              data_scope: 4,
              sort: 10,
              status: 1,
              remark: '',
              menu_ids: ['11'],
              dept_ids: [],
              created_at: null,
              updated_at: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/system/roles') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              items: [
                {
                  id: '5',
                  code: 'editor',
                  name: '编辑员',
                  data_scope: 4,
                  sort: 10,
                  status: 1,
                  remark: '',
                  created_at: null,
                  updated_at: null,
                },
              ],
              total: 1,
              page: 1,
              page_size: 20,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ code: 0, msg: 'ok', data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const roleAdmin = {
      id: '1',
      username: 'admin',
      isSuperAdmin: true,
      permissions: ['system:role:list', 'system:role:view', 'system:role:update'],
      menus: [],
    };

    const user = userEvent.setup();
    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: roleAdmin }}
        disableSse
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.click(await screen.findByRole('button', { name: '操作 编辑员' }));
    await user.click(await screen.findByRole('menuitem', { name: '编辑授权' }));

    const dialog = await screen.findByRole('dialog');
    const nameInput = await within(dialog).findByLabelText('角色名称');

    // 1. 先触发服务端 422 错误（remark），再清空 name 并失焦/触发单字段客户端校验（避免 handleSubmit 清空其他字段 server 错误）
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));
    expect(await within(dialog).findByText('服务端备注冲突')).toBeInTheDocument();

    await user.clear(nameInput);
    // React Hook Form 提交校验后已进入 reValidateMode='onChange'，清空 name 会直接触发 name 字段客户端校验且保留 remark 的 server 错误
    expect(await within(dialog).findByText('请输入角色名称')).toBeInTheDocument();
    expect(within(dialog).getByText('服务端备注冲突')).toBeInTheDocument();

    // 2. 切语言为英文：客户端错误（name）即时切英文，服务端错误（remark）原样保留
    act(() => {
      applyLocaleChange('en-US', { persist: true });
    });
    expect(await within(dialog).findByText('Please enter a role name')).toBeInTheDocument();
    expect(within(dialog).getByText('服务端备注冲突')).toBeInTheDocument();

    // 3. 修复 name 并发起第 2 次提交（pending 中），提交期间切回中文 -> 提交锁与关闭锁保持激活
    await user.type(within(dialog).getByLabelText('Role Name'), 'Senior Editor');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: /Submitting/ })).toBeDisabled();
    });

    act(() => {
      applyLocaleChange('zh-CN', { persist: true });
    });

    // 提交中按钮仍锁定禁用、取消按钮仍禁用且弹窗未被重建关闭
    expect(within(dialog).getByRole('button', { name: /提交中/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled();

    await act(async () => {
      putDeferred.resolve(
        new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              id: '5',
              code: 'editor',
              name: 'Senior Editor',
              data_scope: 4,
              sort: 10,
              status: 1,
              remark: '',
              menu_ids: ['11'],
              dept_ids: [],
              created_at: null,
              updated_at: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
