import { render, screen, waitFor } from '@testing-library/react';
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
import { opsModule } from '@/modules/ops';
import { resolveAuditActionLabel } from '@/modules/ops/auditActionLabel';

describe('Ops module i18n, audit action label translation, and legacy Chinese fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('covers bilingual menuTitleKeys for all ops built-in directory and pages', () => {
    const registry = createModuleRegistry([opsModule]);
    const codes = ['ops', 'ops.login_logs', 'ops.operation_logs', 'ops.server'];
    for (const code of codes) {
      const key = registry.menuTitleKeys[code];
      expect(key).toBeDefined();
      expect(translateKeyStrict(key!, 'zh-CN')).not.toBeNull();
      expect(translateKeyStrict(key!, 'en-US')).not.toBeNull();
    }
  });

  it('translates standard English audit action keys in zh-CN and en-US while keeping legacy Chinese labels unchanged', () => {
    applyLocaleChange('zh-CN', { persist: false });
    expect(resolveAuditActionLabel('system.user.create')).toBe('新建管理员');
    expect(resolveAuditActionLabel('system.menu.sync')).toBe('一键同步模块菜单');
    expect(resolveAuditActionLabel('新建管理员')).toBe('新建管理员');
    expect(resolveAuditActionLabel('custom.unknown.action')).toBe('custom.unknown.action');

    applyLocaleChange('en-US', { persist: false });
    expect(resolveAuditActionLabel('system.user.create')).toBe('Create Administrator');
    expect(resolveAuditActionLabel('system.menu.sync')).toBe('Sync Module Menus');
    // Historical Chinese action_label safely falls back verbatim
    expect(resolveAuditActionLabel('新建管理员')).toBe('新建管理员');
    expect(resolveAuditActionLabel('custom.unknown.action')).toBe('custom.unknown.action');
  });

  it('renders OperationLogsPage and LogDetailDialog bilingually for both standard keys and legacy Chinese records', async () => {
    const registry = createModuleRegistry([opsModule]);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('/api/v1/ops/operation-logs/101')) {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              id: 101,
              user_id: 1,
              username: 'admin',
              nickname: 'Admin',
              method: 'POST',
              path: '/api/v1/system/users',
              route_name: 'system.users.store',
              permission_code: 'system:user:create',
              action_label: 'system.user.create',
              http_status: 200,
              response_code: 0,
              duration_ms: 12,
              client_ip: '127.0.0.1',
              request_id: 'req-op-101',
              created_at: '2026-12-18T10:00:00+08:00',
              request_query: null,
              request_body: '{"username":"bob"}',
              error_message: '',
              user_agent: 'Mozilla/5.0',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v1/ops/operation-logs')) {
        return new Response(
          JSON.stringify({
            code: 0,
            msg: 'ok',
            data: {
              items: [
                {
                  id: 101,
                  user_id: 1,
                  username: 'admin',
                  nickname: 'Admin',
                  method: 'POST',
                  path: '/api/v1/system/users',
                  route_name: 'system.users.store',
                  permission_code: 'system:user:create',
                  action_label: 'system.user.create',
                  http_status: 200,
                  response_code: 0,
                  duration_ms: 12,
                  client_ip: '127.0.0.1',
                  request_id: 'req-op-101',
                  created_at: '2026-12-18T10:00:00+08:00',
                },
                {
                  id: 102,
                  user_id: 1,
                  username: 'admin',
                  nickname: 'Admin',
                  method: 'POST',
                  path: '/api/v1/system/depts',
                  route_name: 'system.depts.store',
                  permission_code: 'system:dept:create',
                  action_label: '历史中文操作',
                  http_status: 200,
                  response_code: 0,
                  duration_ms: 8,
                  client_ip: '127.0.0.1',
                  request_id: 'req-op-102',
                  created_at: '2026-12-18T09:00:00+08:00',
                },
              ],
              total: 2,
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

    const opsUser = {
      id: '1',
      username: 'admin',
      isSuperAdmin: true,
      permissions: ['ops:operation-log:list', 'ops:operation-log:view'],
      menus: [],
    };

    const user = userEvent.setup();
    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: opsUser }}
        disableSse
      >
        <MemoryRouter initialEntries={['/ops/operation-logs']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('新建管理员')).toBeInTheDocument();
    expect(screen.getByText('历史中文操作')).toBeInTheDocument();

    // Switch to English via topbar
    await user.click(screen.getByRole('button', { name: '切换语言' }));
    await user.click(await screen.findByRole('menuitem', { name: 'English' }));

    await waitFor(() => {
      expect(screen.getByText('Create Administrator')).toBeInTheDocument();
    });
    // Legacy Chinese label preserved verbatim
    expect(screen.getByText('历史中文操作')).toBeInTheDocument();

    // Open detail dialog for standard English key record -> renders English translated action
    const detailButtons = screen.getAllByRole('button', { name: 'Details' });
    await user.click(detailButtons[0]!);
    expect(await screen.findByText('Operation Log Details')).toBeInTheDocument();
    expect(screen.getAllByText('Create Administrator').length).toBeGreaterThanOrEqual(2);
  });
});
