import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import type { AuthMenuNode, AuthUser } from '@/common/auth/AuthProvider';
import { applyLocaleChange, LOCALE_STORAGE_KEY } from '@/common/i18n';
import { createModuleRegistry } from '@/common/module/registry';
import type { ModuleDefinition } from '@/common/module/types';
import { resolveDisplayNavigationTree } from '@/common/navigation/displayMenus';
import { resolveRouteMeta } from '@/common/navigation/pageTitle';
import { useTabPageState } from '@/common/navigation/TabsProvider';
import { buildMenuSearchItems } from '@/common/search/menuSearch';

const testModules: ModuleDefinition[] = [
  {
    name: 'demoNav',
    permissions: ['demo:users:list', 'demo:roles:list', 'demo:custom:list'],
    locales: {
      'zh-CN': {
        menus: {
          system: '系统管理',
          users: '管理员管理',
          roles: '角色管理',
        },
        routes: {
          users: '管理员管理',
          roles: '角色管理',
          custom: '扩展页面',
        },
      },
      'en-US': {
        menus: {
          system: 'System',
          users: 'Administrators',
          roles: 'Roles',
        },
        routes: {
          users: 'Administrators',
          roles: 'Roles',
          custom: 'Custom Route Title',
        },
      },
    },
    menuTitleKeys: {
      'demo.system': 'demoNav:menus.system',
      'demo.users': 'demoNav:menus.users',
      'demo.roles': 'demoNav:menus.roles',
      'demo.missing_key': 'demoNav:menus.non_existent',
    },
    menus: [
      {
        key: 'users',
        label: '管理员管理',
        labelKey: 'demoNav:routes.users',
        path: '/demo/users',
        permission: 'demo:users:list',
      },
    ],
    routes: [
      {
        path: '/demo/users',
        title: '管理员管理',
        titleKey: 'demoNav:routes.users',
        permission: 'demo:users:list',
        element: <StatefulPageProbe />,
      },
      {
        path: '/demo/roles',
        title: '角色管理',
        titleKey: 'demoNav:routes.roles',
        permission: 'demo:roles:list',
        element: <div>Roles View</div>,
      },
      {
        path: '/demo/custom',
        title: '扩展页面',
        titleKey: 'demoNav:routes.custom',
        permission: 'demo:custom:list',
        element: <div>Custom View</div>,
      },
    ],
  },
];

function StatefulPageProbe() {
  const [draft, setDraft] = useTabPageState('/demo/users', () => '');
  return (
    <div>
      <input
        aria-label="draft-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
    </div>
  );
}

describe('Whole-tree display navigation resolver and unified title consumers', () => {
  afterEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('resolves routeless directories and pages consistently on locale mismatch, preserves custom titles, avoids raw keys, and never mutates source menus', () => {
    const registry = createModuleRegistry(testModules);
    const sourceMenus: readonly AuthMenuNode[] = [
      {
        id: '1',
        code: 'demo.system',
        type: 1,
        title: '系统管理',
        isCustomTitle: false,
        icon: 'Settings',
        routePath: null,
        permissionCode: null,
        sort: 10,
        children: [
          {
            id: '2',
            code: 'demo.users',
            type: 2,
            title: '管理员管理',
            isCustomTitle: false,
            icon: 'Users',
            routePath: '/demo/users',
            permissionCode: 'demo:users:list',
            sort: 10,
            children: [],
          },
          {
            id: '3',
            code: 'demo.roles',
            type: 2,
            title: '手工角色名',
            isCustomTitle: true,
            icon: 'Shield',
            routePath: '/demo/roles',
            permissionCode: 'demo:roles:list',
            sort: 20,
            children: [],
          },
          {
            id: '4',
            code: 'demo.missing_key',
            type: 2,
            title: '未知页面原名',
            isCustomTitle: false,
            icon: 'FileText',
            routePath: '/demo/custom',
            permissionCode: 'demo:custom:list',
            sort: 30,
            children: [],
          },
          {
            id: '5',
            code: 'demo.unknown_dir',
            type: 1,
            title: '自建目录',
            isCustomTitle: false,
            icon: 'Layers',
            routePath: null,
            permissionCode: null,
            sort: 40,
            children: [],
          },
        ],
      },
    ];

    // Mismatch: menusLocale='zh-CN', currentLocale='en-US'
    const degraded = resolveDisplayNavigationTree({
      menus: sourceMenus,
      menusLocale: 'zh-CN',
      currentLocale: 'en-US',
      registry,
    });

    expect(degraded?.[0]?.title).toBe('System');
    expect(degraded?.[0]?.children[0]?.title).toBe('Administrators');
    // Hand-renamed node stays preserved
    expect(degraded?.[0]?.children[1]?.title).toBe('手工角色名');
    // Missing menuTitleKeys translation falls back to route titleKey (never exposes raw key)
    expect(degraded?.[0]?.children[2]?.title).toBe('Custom Route Title');
    // Unknown routeless directory falls back to original backend title
    expect(degraded?.[0]?.children[3]?.title).toBe('自建目录');
    // Original authoritative menus are untouched
    expect(sourceMenus[0]?.title).toBe('系统管理');
    expect(sourceMenus[0]?.children[0]?.title).toBe('管理员管理');

    // Search items built from the same display tree include English directory ancestor & searchText
    const searchItems = buildMenuSearchItems({
      userMenus: degraded,
      staticMenus: [],
      routes: registry.routes,
      hasPermission: () => true,
      locale: 'en-US',
    });
    const usersSearch = searchItems.find((item) => item.path === '/demo/users');
    expect(usersSearch?.title).toBe('Administrators');
    expect(usersSearch?.breadcrumb).toBe('System / Administrators');
    expect(usersSearch?.searchText).toContain('system');
    expect(usersSearch?.searchText).toContain('administrators');

    // Matched locale restores backend priority (even when backend title differs from local default)
    const refreshedBackendMenus: readonly AuthMenuNode[] = [
      {
        ...sourceMenus[0]!,
        title: 'Backend Custom English System',
        children: [
          {
            ...sourceMenus[0]!.children[0]!,
            title: 'Backend Admins',
          },
        ],
      },
    ];
    const matched = resolveDisplayNavigationTree({
      menus: refreshedBackendMenus,
      menusLocale: 'en-US',
      currentLocale: 'en-US',
      registry,
    });
    expect(matched?.[0]?.title).toBe('Backend Custom English System');
    expect(matched?.[0]?.children[0]?.title).toBe('Backend Admins');

    // Empty tree menus: [] stays empty (never falls back to static menus)
    expect(
      resolveDisplayNavigationTree({
        menus: [],
        menusLocale: 'zh-CN',
        currentLocale: 'en-US',
        registry,
      })
    ).toEqual([]);

    // Undefined menus stays undefined (legacy fallback preserved)
    expect(
      resolveDisplayNavigationTree({
        menus: undefined,
        menusLocale: 'zh-CN',
        currentLocale: 'en-US',
        registry,
      })
    ).toBeUndefined();

    // Pure route meta resolves special views cleanly in English
    expect(
      resolveRouteMeta({
        pathname: '/',
        registry,
        dynamicMenus: [],
        menusLocale: 'zh-CN',
        locale: 'en-US',
        isAuthenticated: true,
        hasPermission: () => true,
      }).title
    ).toBe('Dashboard');
  });

  it('synchronizes sidebar, breadcrumb, global search, tabs, and document.title when locale changes while preserving tab page draft', async () => {
    const registry = createModuleRegistry(testModules);
    const user: AuthUser = {
      id: '1',
      username: 'admin',
      isSuperAdmin: true,
      permissions: ['demo:users:list', 'demo:roles:list'],
      menus: [
        {
          id: '1',
          code: 'demo.system',
          type: 1,
          title: '系统管理',
          isCustomTitle: false,
          icon: 'Settings',
          routePath: null,
          permissionCode: null,
          sort: 10,
          children: [
            {
              id: '2',
              code: 'demo.users',
              type: 2,
              title: '管理员管理',
              isCustomTitle: false,
              icon: 'Users',
              routePath: '/demo/users',
              permissionCode: 'demo:users:list',
              sort: 10,
              children: [],
            },
            {
              id: '3',
              code: 'demo.roles',
              type: 2,
              title: '手工角色名',
              isCustomTitle: true,
              icon: 'Shield',
              routePath: '/demo/roles',
              permissionCode: 'demo:roles:list',
              sort: 20,
              children: [],
            },
          ],
        },
      ],
    };

    const userEvt = userEvent.setup();
    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user, menusLocale: 'zh-CN' }}
        fetchCurrentUser={async () => {
          throw new Error('network down');
        }}
        disableSse
      >
        <MemoryRouter initialEntries={['/demo/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    const input = await screen.findByLabelText('draft-input');
    await userEvt.type(input, 'keep-me');
    expect(document.title).toBe('管理员管理');

    // Switch to English via topbar switcher (even if backend refresh fails, degraded titles take effect immediately)
    await userEvt.click(screen.getByRole('button', { name: '切换语言' }));
    await userEvt.click(await screen.findByRole('menuitem', { name: 'English' }));

    await waitFor(() => {
      expect(document.title).toBe('Administrators');
    });

    const nav = screen.getByLabelText('Main navigation');
    expect(within(nav).getByText('System')).toBeInTheDocument();
    expect(within(nav).getByText('Administrators')).toBeInTheDocument();
    expect(within(nav).getByText('手工角色名')).toBeInTheDocument();

    const breadcrumb = screen.getByRole('navigation', { name: 'breadcrumb' });
    expect(breadcrumb).toHaveTextContent('Dashboard');
    expect(breadcrumb).toHaveTextContent('System');
    expect(breadcrumb).toHaveTextContent('Administrators');

    const tabsBar = screen.getByRole('tablist', { name: 'Open page tabs' });
    expect(within(tabsBar).getByText('Administrators')).toBeInTheDocument();
    // Tab draft input is preserved across locale switch
    expect(screen.getByLabelText('draft-input')).toHaveValue('keep-me');
  });
});
