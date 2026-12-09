import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useNavigate } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { mapBackendAuthMenus } from '@/common/auth/AuthProvider';
import { createModuleRegistry } from '@/common/module/registry';

const menus = mapBackendAuthMenus([
  {
    id: '1', code: 'system', type: 1, title: '系统管理', children: [
      { id: '2', code: 'users', type: 2, title: '管理员管理', route_path: '/system/users' },
    ],
  },
  {
    id: '3', code: 'ops', type: 1, title: '运维管理', children: [
      {
        id: '4', code: 'logs', type: 1, title: '审计日志', children: [
          { id: '5', code: 'login-logs', type: 2, title: '登录日志', route_path: '/ops/login-logs' },
          { id: '6', code: 'operation-logs', type: 2, title: '操作日志', route_path: '/ops/operation-logs' },
        ],
      },
    ],
  },
]);

function NavigationPage({ title }: { title: string }) {
  const navigate = useNavigate();
  return (
    <div>
      <h1>{title}</h1>
      <button type="button" onClick={() => void navigate('/ops/login-logs')}>打开登录日志</button>
      <button type="button" onClick={() => void navigate('/ops/operation-logs')}>打开操作日志</button>
      <button type="button" onClick={() => void navigate('/system/users')}>打开管理员管理</button>
      <button type="button" onClick={() => void navigate(-1)}>返回上一页</button>
    </div>
  );
}

function renderNavigation(pathname: string) {
  const registry = createModuleRegistry([{
    name: 'navigation-test', permissions: [], menus: [], routes: [
      { path: '/system/users', element: <NavigationPage title="管理员页面" /> },
      { path: '/ops/login-logs', element: <NavigationPage title="登录日志页面" /> },
      { path: '/ops/operation-logs', element: <NavigationPage title="操作日志页面" /> },
    ],
  }]);
  return render(
    <AppProviders disableAutoHydrate initialSession={{
      token: 'navigation-test', user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true, menus },
    }}>
      <MemoryRouter initialEntries={[pathname]}>
        <AppRoutes registry={registry} />
      </MemoryRouter>
    </AppProviders>
  );
}

describe('dynamic navigation expansion', () => {
  it('opens active ancestors on navigation and supports manual collapse without uncontrolled-state warnings', async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, 'error');
    const warnings = vi.spyOn(console, 'warn');
    const hasCollapsibleWarning = () => [...errors.mock.calls, ...warnings.mock.calls].some((args) =>
      args.some((value) => typeof value === 'string' && value.includes('Collapsible') && value.includes('default open state'))
    );

    try {
      renderNavigation('/system/users');
      const nav = within(screen.getByLabelText('主导航'));
      expect(nav.getByRole('button', { name: '系统管理' })).toHaveAttribute('aria-expanded', 'true');
      expect(nav.getByRole('button', { name: '运维管理' })).toHaveAttribute('aria-expanded', 'false');

      await user.click(screen.getByRole('button', { name: '打开登录日志' }));
      expect(await screen.findByRole('heading', { name: '登录日志页面' })).toBeInTheDocument();
      expect(hasCollapsibleWarning()).toBe(false);
      expect(nav.getByRole('button', { name: '运维管理' })).toHaveAttribute('aria-expanded', 'true');
      expect(nav.getByRole('button', { name: '审计日志' })).toHaveAttribute('aria-expanded', 'true');
      expect(nav.getByRole('link', { name: '登录日志' })).toBeVisible();

      await user.click(nav.getByRole('button', { name: '审计日志' }));
      expect(nav.getByRole('button', { name: '审计日志' })).toHaveAttribute('aria-expanded', 'false');
      await user.click(screen.getByRole('button', { name: '打开操作日志' }));
      expect(await screen.findByRole('heading', { name: '操作日志页面' })).toBeInTheDocument();
      expect(nav.getByRole('button', { name: '审计日志' })).toHaveAttribute('aria-expanded', 'true');

      await user.click(nav.getByRole('button', { name: '运维管理' }));
      expect(nav.getByRole('button', { name: '运维管理' })).toHaveAttribute('aria-expanded', 'false');
      await user.click(screen.getByRole('button', { name: '打开管理员管理' }));
      expect(await screen.findByRole('heading', { name: '管理员页面' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '返回上一页' }));
      expect(await screen.findByRole('heading', { name: '操作日志页面' })).toBeInTheDocument();
      expect(nav.getByRole('button', { name: '运维管理' })).toHaveAttribute('aria-expanded', 'true');
      expect(nav.getByRole('button', { name: '审计日志' })).toHaveAttribute('aria-expanded', 'true');
      expect(hasCollapsibleWarning()).toBe(false);
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
    }
  });

  it('expands all ancestors for a direct login-log entry and retains unrelated manually opened branches', async () => {
    const user = userEvent.setup();
    renderNavigation('/ops/login-logs');
    const nav = within(screen.getByLabelText('主导航'));
    expect(nav.getByRole('button', { name: '运维管理' })).toHaveAttribute('aria-expanded', 'true');
    expect(nav.getByRole('button', { name: '审计日志' })).toHaveAttribute('aria-expanded', 'true');
    await user.click(nav.getByRole('button', { name: '系统管理' }));
    await user.click(nav.getByRole('link', { name: '操作日志' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: '操作日志页面' })).toBeInTheDocument());
    expect(nav.getByRole('button', { name: '系统管理' })).toHaveAttribute('aria-expanded', 'true');
  });
});
