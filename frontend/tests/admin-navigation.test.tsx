import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { mapBackendAuthMenus } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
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

describe('top-right header fullscreen toggle', () => {
  afterEach(() => {
    notify.dismiss();
    cleanup();
    vi.restoreAllMocks();
  });

  it('toggles document fullscreen on click, syncs external Escape exit via fullscreenchange, and warns gracefully when unsupported', async () => {
    const user = userEvent.setup();
    let currentFullscreenEl: Element | null = null;

    const origFsEl = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    const origFsEnabled = Object.getOwnPropertyDescriptor(document, 'fullscreenEnabled');
    const origRequest = Object.getOwnPropertyDescriptor(document.documentElement, 'requestFullscreen');
    const origExit = Object.getOwnPropertyDescriptor(document, 'exitFullscreen');

    const requestFullscreen = vi.fn(async () => {
      currentFullscreenEl = document.documentElement;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    const exitFullscreen = vi.fn(async () => {
      currentFullscreenEl = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    });

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => currentFullscreenEl,
    });
    Object.defineProperty(document, 'fullscreenEnabled', {
      configurable: true,
      get: () => true,
    });
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    });
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: exitFullscreen,
    });

    try {
      renderNavigation('/system/users');

      // 1. 位于顶栏右上角，与明暗主题切换按钮处于同一操作组
      const enterBtn = screen.getByRole('button', { name: '进入全屏' });
      const themeBtn = screen.getByRole('button', { name: '切换主题' });
      expect(enterBtn).toHaveAttribute('aria-pressed', 'false');
      expect(enterBtn.closest('header')).not.toBeNull();
      expect(enterBtn.parentElement).toBe(themeBtn.parentElement);

      // 2. 点击一键进入全屏 -> 按钮切换为「退出全屏」
      await user.click(enterBtn);
      expect(requestFullscreen).toHaveBeenCalledTimes(1);
      const exitBtn = await screen.findByRole('button', { name: '退出全屏' });
      expect(exitBtn).toHaveAttribute('aria-pressed', 'true');

      // 3. 再次点击恢复窗口 -> 调用 exitFullscreen 并切回「进入全屏」
      await user.click(exitBtn);
      expect(exitFullscreen).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole('button', { name: '进入全屏' })).toHaveAttribute(
        'aria-pressed',
        'false'
      );

      // 4. 再次进入全屏后，模拟浏览器原生 Esc 退出触发 fullscreenchange -> 状态自动同步恢复
      await user.click(screen.getByRole('button', { name: '进入全屏' }));
      expect(await screen.findByRole('button', { name: '退出全屏' })).toBeInTheDocument();
      act(() => {
        currentFullscreenEl = null;
        document.dispatchEvent(new Event('fullscreenchange'));
      });
      expect(await screen.findByRole('button', { name: '进入全屏' })).toHaveAttribute(
        'aria-pressed',
        'false'
      );

      // 5. 浏览器不支持全屏时给出友好提示且不抛异常
      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        get: () => false,
      });
      await user.click(screen.getByRole('button', { name: '进入全屏' }));
      expect(await screen.findByText('当前浏览器环境不支持全屏模式')).toBeInTheDocument();
    } finally {
      if (origFsEl) {
        Object.defineProperty(document, 'fullscreenElement', origFsEl);
      } else {
        delete (document as unknown as Record<string, unknown>)['fullscreenElement'];
      }
      if (origFsEnabled) {
        Object.defineProperty(document, 'fullscreenEnabled', origFsEnabled);
      } else {
        delete (document as unknown as Record<string, unknown>)['fullscreenEnabled'];
      }
      if (origRequest) {
        Object.defineProperty(document.documentElement, 'requestFullscreen', origRequest);
      } else {
        delete (document.documentElement as unknown as Record<string, unknown>)['requestFullscreen'];
      }
      if (origExit) {
        Object.defineProperty(document, 'exitFullscreen', origExit);
      } else {
        delete (document as unknown as Record<string, unknown>)['exitFullscreen'];
      }
    }
  });

  it('determines WebKit void fullscreen enter/exit outcome from webkitfullscreenchange and webkitfullscreenerror events', async () => {
    const user = userEvent.setup();
    let webkitFullscreenEl: Element | null = null;

    const origFsEnabled = Object.getOwnPropertyDescriptor(document, 'fullscreenEnabled');
    const origRequest = Object.getOwnPropertyDescriptor(document.documentElement, 'requestFullscreen');
    const origExit = Object.getOwnPropertyDescriptor(document, 'exitFullscreen');
    const origWebkitEl = Object.getOwnPropertyDescriptor(document, 'webkitFullscreenElement');
    const origWebkitEnabled = Object.getOwnPropertyDescriptor(document, 'webkitFullscreenEnabled');
    const origWebkitReq = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'webkitRequestFullscreen'
    );
    const origWebkitExit = Object.getOwnPropertyDescriptor(document, 'webkitExitFullscreen');

    // 模拟仅支持 void 返回值 WebKit 全屏 API 的浏览器环境
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => false });
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(document, 'webkitFullscreenElement', {
      configurable: true,
      get: () => webkitFullscreenEl,
    });
    Object.defineProperty(document, 'webkitFullscreenEnabled', {
      configurable: true,
      get: () => true,
    });

    let nextEnterShouldFail = true;
    let nextExitShouldFail = true;

    const webkitRequestFullscreen = vi.fn(() => {
      // 返回 void（undefined），随后异步派发 webkitfullscreenerror 或 webkitfullscreenchange
      queueMicrotask(() => {
        if (nextEnterShouldFail) {
          document.dispatchEvent(new Event('webkitfullscreenerror'));
        } else {
          webkitFullscreenEl = document.documentElement;
          document.dispatchEvent(new Event('webkitfullscreenchange'));
        }
      });
    });

    const webkitExitFullscreen = vi.fn(() => {
      queueMicrotask(() => {
        if (nextExitShouldFail) {
          document.dispatchEvent(new Event('webkitfullscreenerror'));
        } else {
          webkitFullscreenEl = null;
          document.dispatchEvent(new Event('webkitfullscreenchange'));
        }
      });
    });

    Object.defineProperty(document.documentElement, 'webkitRequestFullscreen', {
      configurable: true,
      value: webkitRequestFullscreen,
    });
    Object.defineProperty(document, 'webkitExitFullscreen', {
      configurable: true,
      value: webkitExitFullscreen,
    });

    const warningSpy = vi.spyOn(notify, 'warning');

    try {
      renderNavigation('/system/users');

      // 1. WebKit 进入全屏返回 void 后异步派发 webkitfullscreenerror -> 必须判定失败并弹出告警提示
      await user.click(screen.getByRole('button', { name: '进入全屏' }));
      expect(webkitRequestFullscreen).toHaveBeenCalledTimes(1);
      expect(
        await screen.findByText('切换全屏失败，当前环境可能限制了全屏权限')
      ).toBeInTheDocument();
      expect(warningSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: '进入全屏' })).toHaveAttribute(
        'aria-pressed',
        'false'
      );

      notify.dismiss();
      warningSpy.mockClear();

      // 2. WebKit 进入全屏返回 void 后异步派发 webkitfullscreenchange -> 正确进入全屏且不弹错误提示
      nextEnterShouldFail = false;
      await user.click(screen.getByRole('button', { name: '进入全屏' }));
      const exitBtn = await screen.findByRole('button', { name: '退出全屏' });
      expect(exitBtn).toHaveAttribute('aria-pressed', 'true');
      expect(warningSpy).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(
          screen.queryByText('切换全屏失败，当前环境可能限制了全屏权限')
        ).not.toBeInTheDocument();
      });

      // 3. WebKit 退出全屏返回 void 后异步派发 webkitfullscreenerror -> 弹出失败提示且保持全屏状态
      await user.click(exitBtn);
      expect(webkitExitFullscreen).toHaveBeenCalledTimes(1);
      expect(
        await screen.findByText('切换全屏失败，当前环境可能限制了全屏权限')
      ).toBeInTheDocument();
      expect(warningSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: '退出全屏' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );

      notify.dismiss();
      warningSpy.mockClear();

      // 4. WebKit 退出全屏返回 void 后异步派发 webkitfullscreenchange -> 正常恢复窗口且不弹错误提示
      nextExitShouldFail = false;
      await user.click(screen.getByRole('button', { name: '退出全屏' }));
      expect(await screen.findByRole('button', { name: '进入全屏' })).toHaveAttribute(
        'aria-pressed',
        'false'
      );
      expect(warningSpy).not.toHaveBeenCalled();
    } finally {
      warningSpy.mockRestore();
      const restore = (
        target: object,
        key: string,
        desc: PropertyDescriptor | undefined
      ) => {
        if (desc) {
          Object.defineProperty(target, key, desc);
        } else {
          delete (target as Record<string, unknown>)[key];
        }
      };
      restore(document, 'fullscreenEnabled', origFsEnabled);
      restore(document.documentElement, 'requestFullscreen', origRequest);
      restore(document, 'exitFullscreen', origExit);
      restore(document, 'webkitFullscreenElement', origWebkitEl);
      restore(document, 'webkitFullscreenEnabled', origWebkitEnabled);
      restore(document.documentElement, 'webkitRequestFullscreen', origWebkitReq);
      restore(document, 'webkitExitFullscreen', origWebkitExit);
    }
  });
});
