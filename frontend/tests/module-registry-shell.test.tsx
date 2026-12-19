import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { translateKeyStrict } from '@/common/i18n';
import { createModuleRegistry } from '@/common/module/registry';
import type { ModuleDefinition } from '@/common/module/types';

const sampleModules: ModuleDefinition[] = [
  {
    name: 'system',
    permissions: ['system:user:list', 'system:role:list'],
    menus: [
      { key: 'users', label: '用户管理', path: '/system/users', permission: 'system:user:list', order: 1 },
      { key: 'roles', label: '角色管理', path: '/system/roles', permission: 'system:role:list', order: 2 },
    ],
    routes: [
      { path: '/system/users', permission: 'system:user:list', element: <div>Users Page</div> },
      { path: '/system/roles', permission: 'system:role:list', element: <div>Roles Page</div> },
    ],
  },
];

describe('ModuleRegistry and AdminLayout shell', () => {
  it('mounts registered module routes and filters sidebar menus by user permissions', () => {
    const registry = createModuleRegistry(sampleModules);

    render(
      <AppProviders
        initialToken="tok"
        initialUser={{ id: '1', username: 'operator', permissions: ['system:user:list'] }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(screen.getByText('Users Page')).toBeInTheDocument();
    const mainNav = screen.getByLabelText('主导航');
    expect(within(mainNav).getByRole('link', { name: '用户管理' })).toBeInTheDocument();
    expect(within(mainNav).queryByRole('link', { name: '角色管理' })).not.toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent('用户管理');
    expect(screen.getByRole('button', { name: '切换侧边栏' })).toBeInTheDocument();
  });

  it('intercepts unauthorized module route and displays 403 ForbiddenView', () => {
    const registry = createModuleRegistry(sampleModules);

    render(
      <AppProviders
        initialToken="tok"
        initialUser={{ id: '1', username: 'operator', permissions: ['system:user:list'] }}
      >
        <MemoryRouter initialEntries={['/system/roles']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(screen.queryByText('Roles Page')).not.toBeInTheDocument();
    expect(screen.getByText('403 无访问权限')).toBeInTheDocument();
  });

  it('throws on duplicate module names or duplicate permission codes', () => {
    expect(() =>
      createModuleRegistry([
        { name: 'system', routes: [], menus: [], permissions: [] },
        { name: 'system', routes: [], menus: [], permissions: [] },
      ])
    ).toThrow(/Duplicate frontend module name/);

    expect(() =>
      createModuleRegistry([
        { name: 'a', routes: [], menus: [], permissions: ['system:user:list'] },
        { name: 'b', routes: [], menus: [], permissions: ['system:user:list'] },
      ])
    ).toThrow(/Duplicate frontend permission code/);
  });

  it('registers module locales and menuTitleKeys including routeless directories and rejects duplicate menuTitleKeys codes', () => {
    const registry = createModuleRegistry([
      {
        name: 'demoMod',
        routes: [],
        menus: [],
        permissions: [],
        locales: {
          'zh-CN': { menus: { dir: '示例目录', page: '示例页面' } },
          'en-US': { menus: { dir: 'Demo Directory', page: 'Demo Page' } },
        },
        menuTitleKeys: {
          'demo.dir': 'demoMod:menus.dir',
          'demo.page': 'demoMod:menus.page',
        },
      },
    ]);

    expect(registry.menuTitleKeys['demo.dir']).toBe('demoMod:menus.dir');
    expect(translateKeyStrict(registry.menuTitleKeys['demo.dir'] ?? '', 'en-US')).toBe(
      'Demo Directory'
    );
    expect(translateKeyStrict(registry.menuTitleKeys['demo.dir'] ?? '', 'zh-CN')).toBe('示例目录');

    expect(() =>
      createModuleRegistry([
        {
          name: 'm1',
          routes: [],
          menus: [],
          permissions: [],
          menuTitleKeys: { 'shared.code': 'm1:menus.shared' },
        },
        {
          name: 'm2',
          routes: [],
          menus: [],
          permissions: [],
          menuTitleKeys: { 'shared.code': 'm2:menus.shared' },
        },
      ])
    ).toThrow(/Duplicate frontend menuTitleKeys code "shared\.code"/);
  });
});
