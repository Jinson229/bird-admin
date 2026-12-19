import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import {
  applyLocaleChange,
  LOCALE_STORAGE_KEY,
  translateKeyStrict,
} from '@/common/i18n';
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

describe('System module i18n, menu query isolation, raw title preservation, and login form revalidation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('covers bilingual menuTitleKeys for all system built-in directories and pages', () => {
    const registry = createModuleRegistry([systemModule]);
    const codes = ['system', 'system.users', 'system.depts', 'system.menus', 'system.roles'];
    for (const code of codes) {
      const key = registry.menuTitleKeys[code];
      expect(key).toBeDefined();
      expect(translateKeyStrict(key!, 'zh-CN')).not.toBeNull();
      expect(translateKeyStrict(key!, 'en-US')).not.toBeNull();
    }
  });

  it('switches language on LoginPage and revalidates existing client errors while preserving input and dirty state', async () => {
    const registry = createModuleRegistry([systemModule]);
    const user = userEvent.setup();

    render(
      <AppProviders initialLocale="zh-CN" disableAutoHydrate disableSse>
        <MemoryRouter initialEntries={['/login']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(screen.getByText('bird-admin 管理后台登录')).toBeInTheDocument();

    // Type username only, leave password empty -> submit triggers client validation error on password
    const usernameInput = screen.getByLabelText('用户名');
    await user.type(usernameInput, 'admin');
    await user.click(screen.getByRole('button', { name: '登录' }));

    expect(await screen.findByText('请输入密码')).toBeInTheDocument();

    // Switch language to English via LoginPage top-right LanguageSwitcher
    await user.click(screen.getByRole('button', { name: '切换语言' }));
    await user.click(await screen.findByRole('menuitem', { name: 'English' }));

    expect(await screen.findByText('Sign in to bird-admin')).toBeInTheDocument();
    // Existing validation error switches to English immediately without clearing username input
    expect(await screen.findByText('Please enter a password')).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toHaveValue('admin');
  });

  it('isolates in-flight zh-CN menu request when switching to en-US mid-load and keeps raw DB title when editing menu in English', async () => {
    const registry = createModuleRegistry([systemModule]);
    const zhMenusDeferred = createDeferred<Response>();
    const enMenusDeferred = createDeferred<Response>();
    const zhFullDeferred = createDeferred<Response>();
    const enFullDeferred = createDeferred<Response>();
    const submittedUpdateBodies: Array<Record<string, unknown>> = [];
    const seenMenuHeaders: string[] = [];

    let zhMenuCalls = 0;
    let enMenuCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      const acceptLang = headers.get('Accept-Language') ?? '';

      if (url.includes('/api/v1/system/menus/permission-options')) {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: [{ code: 'system:user:list', module: 'system' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/system/menus/10') && method === 'PUT') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        submittedUpdateBodies.push(parsed);
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              id: 10,
              parent_id: null,
              code: 'system',
              type: 1,
              title: parsed.title,
              display_title: 'System',
              icon: 'Settings',
              route_path: null,
              permission_code: null,
              sort: parsed.sort,
              visible: true,
              status: 1,
              created_at: null,
              updated_at: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/auth/me') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              id: 1,
              username: 'admin',
              nickname: 'Admin',
              is_super_admin: true,
              permissions: ['system:menu:list', 'system:menu:update', 'system:menu:create'],
              menus: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Language': acceptLang || 'en-US' } }
        );
      }

      if (url.includes('/api/v1/system/menus') && method === 'GET') {
        seenMenuHeaders.push(acceptLang);
        if (acceptLang === 'zh-CN') {
          zhMenuCalls += 1;
          return zhMenuCalls === 1 ? zhMenusDeferred.promise : zhFullDeferred.promise;
        }
        enMenuCalls += 1;
        return enMenuCalls === 1 ? enMenusDeferred.promise : enFullDeferred.promise;
      }

      return new Response(JSON.stringify({ code: 0, msg: 'ok', data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const superUser = {
      id: '1',
      username: 'admin',
      isSuperAdmin: true,
      permissions: ['system:menu:list', 'system:menu:update', 'system:menu:create'],
      menus: [],
    };

    const user = userEvent.setup();
    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: superUser }}
        disableSse
      >
        <MemoryRouter initialEntries={['/system/menus']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // Wait for initial zh-CN menu request to be in-flight
    await waitFor(() => {
      expect(seenMenuHeaders).toContain('zh-CN');
    });

    // Switch to English while zh-CN request is still pending!
    await user.click(screen.getByRole('button', { name: '切换语言' }));
    await user.click(await screen.findByRole('menuitem', { name: 'English' }));

    await waitFor(() => {
      expect(seenMenuHeaders).toContain('en-US');
    });

    const enTreePayload = [
      {
        id: 10,
        parent_id: null,
        code: 'system',
        type: 1,
        title: '系统管理',
        display_title: 'System',
        icon: 'Settings',
        route_path: null,
        permission_code: null,
        sort: 10,
        visible: true,
        status: 1,
        created_at: null,
        updated_at: null,
        children: [],
      },
    ];
    const zhTreePayload = [
      {
        id: 10,
        parent_id: null,
        code: 'system',
        type: 1,
        title: '系统管理',
        display_title: '系统管理',
        icon: 'Settings',
        route_path: null,
        permission_code: null,
        sort: 10,
        visible: true,
        status: 1,
        created_at: null,
        updated_at: null,
        children: [],
      },
    ];

    // Resolve English first, then stale Chinese late -> UI must keep English display_title ('System')
    await act(async () => {
      enMenusDeferred.resolve(
        new Response(JSON.stringify({ code: 0, msg: 'ok', data: enTreePayload }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Language': 'en-US' },
        })
      );
      enFullDeferred.resolve(
        new Response(JSON.stringify({ code: 0, msg: 'ok', data: enTreePayload }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Language': 'en-US' },
        })
      );
    });

    expect(await screen.findByText('System')).toBeInTheDocument();

    await act(async () => {
      zhMenusDeferred.resolve(
        new Response(JSON.stringify({ code: 0, msg: 'ok', data: zhTreePayload }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Language': 'zh-CN' },
        })
      );
      zhFullDeferred.resolve(
        new Response(JSON.stringify({ code: 0, msg: 'ok', data: zhTreePayload }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Language': 'zh-CN' },
        })
      );
    });

    // Late zh-CN response must NOT pollute English view
    expect(screen.getByText('System')).toBeInTheDocument();

    // Open Edit modal in English mode -> title field binds raw DB title '系统管理', NOT display_title 'System'
    await user.click(screen.getByRole('button', { name: 'Actions for System' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));

    const titleInput = await screen.findByLabelText('Title');
    expect(titleInput).toHaveValue('系统管理');
    // Icon dropdown displays English icon label in en-US mode
    expect(screen.getByLabelText('Icon')).toHaveTextContent('Settings (Settings)');

    const sortInput = screen.getByLabelText('Sort Order');
    await user.clear(sortInput);
    await user.type(sortInput, '25');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(submittedUpdateBodies.length).toBeGreaterThan(0);
    });
    const lastUpdate = submittedUpdateBodies.at(-1);
    // Saving sort in English mode preserves raw DB title '系统管理'
    expect(lastUpdate?.title).toBe('系统管理');
    expect(lastUpdate?.sort).toBe(25);

    // Open New Menu modal in English mode -> wait for Edit dialog to close, then verify route preset dropdown renders English labels
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await user.click(await screen.findByRole('button', { name: 'New Menu' }));
    await user.click(await screen.findByLabelText('Select registered route'));
    expect(
      await screen.findByRole('option', { name: 'Administrators (/system/users)' })
    ).toBeInTheDocument();
  });
});
