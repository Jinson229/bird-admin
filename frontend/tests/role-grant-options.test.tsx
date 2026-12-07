import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { ModuleRegistryProvider } from '@/common/module/ModuleRegistryContext';
import { createModuleRegistry } from '@/common/module/registry';
import { systemModule } from '@/modules/system';
import { MenuFormDialog } from '@/modules/system/components/MenuFormDialog';
import { RolesPage } from '@/modules/system/pages/RolesPage';
import type { MenuTreeNode } from '@/modules/system/types';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ code: status === 200 ? 0 : status * 100, msg: '选项服务暂不可用', data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function showRoles(permissions: string[]) {
  render(
    <AppProviders disableAutoHydrate initialSession={{ token: 'test', user: { id: '99', username: 'limited', permissions, isSuperAdmin: false } }}>
      <MemoryRouter><RolesPage /></MemoryRouter>
    </AppProviders>
  );
}

it('role create loads its dedicated options without menu:list, blocks loading/error submission and supports retry', async () => {
  const user = userEvent.setup();
  let resolveOptions!: (value: Response) => void;
  let optionsCalls = 0;
  let writes = 0;
  const urls: string[] = [];
  globalThis.fetch = vi.fn((input, init) => {
    const url = String(input);
    urls.push(url);
    if (init?.method === 'POST') {
      writes++;
      return Promise.resolve(response(null));
    }
    if (url.includes('/roles/grant-options')) {
      optionsCalls++;
      return optionsCalls === 1 ? new Promise<Response>((resolve) => { resolveOptions = resolve; }) : Promise.resolve(response([
        { id: '9007199254740993', title: '用户列表', permission_code: 'system:user:list', route_path: '/system/users', selectable: true, children: [] },
      ]));
    }
    if (url.includes('/depts/options')) return Promise.resolve(response([]));
    return Promise.resolve(response({ items: [], total: 0, page: 1, page_size: 20 }));
  });
  showRoles(['system:role:list', 'system:role:create', 'system:user:list']);
  await user.click(await screen.findByRole('button', { name: '新建角色' }));
  expect(await screen.findByText('正在加载授权选项...')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '确认创建' })).not.toBeInTheDocument();
  resolveOptions(response(null, 403));
  expect(await screen.findByText('加载授权选项失败')).toBeInTheDocument();
  expect(screen.queryByText('暂无可分配菜单。')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '确认创建' })).not.toBeInTheDocument();
  expect(writes).toBe(0);
  await user.click(screen.getByRole('button', { name: /重试/ }));
  expect(await screen.findByText('用户列表')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: '确认创建' })).toBeEnabled();
  expect(optionsCalls).toBe(2);
  expect(urls.some((url) => url.includes('/system/menus'))).toBe(false);
});

it('update without role:view hides the edit action', async () => {
  globalThis.fetch = vi.fn(async () => response({
    items: [{ id: 1, code: 'role', name: '角色', data_scope: 4, sort: 0, status: 1, remark: '', created_at: null, updated_at: null }],
    total: 1, page: 1, page_size: 20,
  }));
  showRoles(['system:role:list', 'system:role:update']);
  await waitFor(() => expect(screen.getByText('角色')).toBeInTheDocument());
  expect(screen.queryByText('编辑授权')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /操作/ })).not.toBeInTheDocument();
});

it('ordinary menu editors can edit display fields while authorization controls remain locked', async () => {
  const user = userEvent.setup();
  const menu: MenuTreeNode = {
    id: 1, parent_id: null, code: 'users', type: 2, title: '用户', icon: null,
    route_path: '/system/users', permission_code: 'system:user:list', sort: 0, visible: true,
    status: 1, created_at: null, updated_at: null, children: [],
  };
  const saved = vi.fn();
  const bodies: unknown[] = [];
  globalThis.fetch = vi.fn(async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as unknown);
    return response(menu);
  });
  render(
    <AppProviders disableAutoHydrate>
      <ModuleRegistryProvider registry={createModuleRegistry([systemModule])}>
        <MenuFormDialog open editingMenu={menu} menuTree={[menu]}
          permissionOptions={[{ code: 'system:user:list', module: 'system' }]}
          canManageAuthorization={false} onOpenChange={() => {}} onSaved={saved} />
      </ModuleRegistryProvider>
    </AppProviders>
  );
  expect(screen.getByLabelText('显示标题')).toBeEnabled();
  expect(screen.getByLabelText('排序号')).toBeEnabled();
  expect(screen.getByLabelText('节点类型')).toBeDisabled();
  expect(screen.getByLabelText('状态')).toBeDisabled();
  expect(screen.getByLabelText('快速绑定已注册前端路由')).toBeDisabled();
  expect(screen.getByLabelText('路由路径 (route_path)')).toBeDisabled();
  await user.clear(screen.getByLabelText('显示标题'));
  await user.type(screen.getByLabelText('显示标题'), '用户管理');
  await user.click(screen.getByRole('button', { name: '保存修改' }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ title: '用户管理', permission_code: 'system:user:list', route_path: '/system/users', status: 1 });
});
