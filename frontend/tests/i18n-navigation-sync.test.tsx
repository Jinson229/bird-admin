import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import {
  AUTH_TOKEN_STORAGE_KEY,
  useAuth,
  type AuthMenuNode,
  type AuthUser,
  type FetchCurrentUserResult,
} from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { ApiAuthError } from '@/common/http/errors';
import { applyLocaleChange, getActiveLocale, LOCALE_STORAGE_KEY } from '@/common/i18n';
import { useLocale } from '@/common/i18n/I18nProvider';
import { useNavigationLocaleSyncOptional } from '@/common/navigation/NavigationLocaleSyncProvider';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeUser(title: string): AuthUser {
  const menus: readonly AuthMenuNode[] = [
    {
      id: '1',
      code: 'system',
      type: 1,
      title,
      isCustomTitle: false,
      icon: 'Settings',
      routePath: null,
      permissionCode: null,
      sort: 10,
      children: [],
    },
  ];
  return {
    id: '1',
    username: 'admin',
    isSuperAdmin: true,
    permissions: ['system:user:list'],
    menus,
  };
}

describe('NavigationLocaleSyncProvider coordinator', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('does not trigger redundant refresh when initial session menusLocale matches current locale or is null', async () => {
    const fetchCurrentUser = vi.fn<() => Promise<FetchCurrentUserResult>>();

    const { rerender, unmount } = render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: makeUser('系统管理'), menusLocale: 'zh-CN' }}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <div>Shell</div>
      </AppProviders>
    );

    rerender(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: makeUser('系统管理'), menusLocale: 'zh-CN' }}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <div>Shell 2</div>
      </AppProviders>
    );

    expect(fetchCurrentUser).not.toHaveBeenCalled();
    unmount();

    // Legacy fixture without menusLocale also never triggers redundant refresh
    render(
      <AppProviders
        initialLocale="en-US"
        initialToken="tok-legacy"
        initialUser={makeUser('系统管理')}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <div>Legacy</div>
      </AppProviders>
    );
    expect(fetchCurrentUser).not.toHaveBeenCalled();
  });

  it('triggers exactly one correction refresh when login completes with stale zh-CN menus while locale switched to en-US mid-flight', async () => {
    const fetchCurrentUser = vi.fn(async () => ({
      user: makeUser('System'),
      menusLocale: getActiveLocale(),
    }));

    let authApi: ReturnType<typeof useAuth> | null = null;
    function Probe() {
      const auth = useAuth();
      const { setLocale } = useLocale();
      authApi = auth;
      return (
        <div>
          <span data-testid="menu-title">{auth.user?.menus?.[0]?.title ?? 'none'}</span>
          <span data-testid="menus-locale">{auth.menusLocale ?? 'null'}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
        </div>
      );
    }

    render(
      <AppProviders
        initialLocale="zh-CN"
        disableAutoHydrate
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <Probe />
      </AppProviders>
    );

    const userEvt = userEvent.setup();
    // User switches to English while login is in flight
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));

    // Stale zh-CN login completes
    act(() => {
      authApi?.setSession('tok-new', makeUser('系统管理'), 'zh-CN');
    });

    await waitFor(() => {
      expect(fetchCurrentUser).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('menu-title')).toHaveTextContent('System');
      expect(screen.getByTestId('menus-locale')).toHaveTextContent('en-US');
    });
  });

  it('triggers exactly one correction refresh when hydration finishes with zh-CN menus after locale switched to en-US mid-hydration', async () => {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'stored-tok');
    const hydrateDeferred = createDeferred<FetchCurrentUserResult>();
    const refreshDeferred = createDeferred<FetchCurrentUserResult>();
    let call = 0;

    const fetchCurrentUser = vi.fn(() => {
      call += 1;
      return call === 1 ? hydrateDeferred.promise : refreshDeferred.promise;
    });

    function Probe() {
      const auth = useAuth();
      const { setLocale } = useLocale();
      return (
        <div>
          <span data-testid="status">{auth.status}</span>
          <span data-testid="menu-title">{auth.user?.menus?.[0]?.title ?? 'none'}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
        </div>
      );
    }

    render(
      <AppProviders initialLocale="zh-CN" fetchCurrentUser={fetchCurrentUser} disableSse>
        <Probe />
      </AppProviders>
    );

    expect(fetchCurrentUser).toHaveBeenCalledTimes(1);
    const userEvt = userEvent.setup();
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));

    // Hydration resolves with old zh-CN menus
    await act(async () => {
      hydrateDeferred.resolve({ user: makeUser('系统管理'), menusLocale: 'zh-CN' });
    });

    await waitFor(() => {
      expect(fetchCurrentUser).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      refreshDeferred.resolve({ user: makeUser('System'), menusLocale: 'en-US' });
    });

    await waitFor(() => {
      expect(screen.getByTestId('menu-title')).toHaveTextContent('System');
    });
  });

  it('does not loop retries on 5xx failure across rerenders/remounts, keeps session, warns once, and allows explicit retry', async () => {
    const warnSpy = vi.spyOn(notify, 'warning').mockImplementation(() => '');
    let shouldFail = true;
    const fetchCurrentUser = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('503 Service Unavailable');
      }
      return { user: makeUser('System'), menusLocale: 'en-US' as const };
    });

    function ShellProbe() {
      const auth = useAuth();
      const { setLocale } = useLocale();
      const sync = useNavigationLocaleSyncOptional();
      const [shellKey, setShellKey] = useState(0);
      return (
        <div>
          <div key={shellKey} data-testid="shell-body">
            <span data-testid="auth-status">{auth.status}</span>
            <span data-testid="menu-title">{auth.user?.menus?.[0]?.title ?? 'none'}</span>
          </div>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
          <button type="button" onClick={() => setShellKey((k) => k + 1)}>
            remount-shell
          </button>
          <button type="button" onClick={() => void sync?.retryNavigationLocaleSync()}>
            explicit-retry
          </button>
        </div>
      );
    }

    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: makeUser('系统管理'), menusLocale: 'zh-CN' }}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <ShellProbe />
      </AppProviders>
    );

    const userEvt = userEvent.setup();
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));

    await waitFor(() => {
      expect(fetchCurrentUser).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });
    // Session preserved despite 5xx failure
    expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');

    // Remounting shell must NOT trigger retry loop
    await userEvt.click(screen.getByRole('button', { name: 'remount-shell' }));
    expect(fetchCurrentUser).toHaveBeenCalledTimes(1);

    // Explicit retry succeeds and updates menus
    shouldFail = false;
    await userEvt.click(screen.getByRole('button', { name: 'explicit-retry' }));
    await waitFor(() => {
      expect(fetchCurrentUser).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('menu-title')).toHaveTextContent('System');
    });
  });

  it('ignores late stale failure/success on rapid locale or account switch and still honors active 401', async () => {
    const warnSpy = vi.spyOn(notify, 'warning').mockImplementation(() => '');
    const d1 = createDeferred<FetchCurrentUserResult>();
    const d2 = createDeferred<FetchCurrentUserResult>();
    let call = 0;

    const fetchCurrentUser = vi.fn(() => {
      call += 1;
      return call === 1 ? d1.promise : d2.promise;
    });

    let authApi: ReturnType<typeof useAuth> | null = null;
    function Probe() {
      const auth = useAuth();
      const { setLocale } = useLocale();
      authApi = auth;
      return (
        <div>
          <span data-testid="status">{auth.status}</span>
          <span data-testid="user-name">{auth.user?.username ?? 'none'}</span>
          <span data-testid="menu-title">{auth.user?.menus?.[0]?.title ?? 'none'}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
          <button type="button" onClick={() => setLocale('zh-CN')}>
            to-zh
          </button>
        </div>
      );
    }

    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok-a', user: makeUser('系统管理'), menusLocale: 'zh-CN' }}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <Probe />
      </AppProviders>
    );

    const userEvt = userEvent.setup();
    // 1. Switch to en-US (starts req #1)
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));
    await waitFor(() => expect(fetchCurrentUser).toHaveBeenCalledTimes(1));

    // 2. Immediately switch account to tok-b with zh-CN menus while still in en-US (starts req #2)
    act(() => {
      authApi?.setSession('tok-b', { ...makeUser('系统管理'), id: '2', username: 'bob' }, 'zh-CN');
    });
    await waitFor(() => expect(fetchCurrentUser).toHaveBeenCalledTimes(2));

    // 3. Stale req #1 fails late -> must NOT warn or disturb tok-b
    await act(async () => {
      d1.reject(new Error('stale network error'));
    });
    expect(warnSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('user-name')).toHaveTextContent('bob');

    // 4. Current active req #2 returns 401 -> must still clear session per existing auth rules
    await act(async () => {
      d2.reject(new ApiAuthError('Unauthorized', 40100, null));
    });
    await waitFor(() => {
      expect(screen.getByTestId('status')).toHaveTextContent('unauthenticated');
    });
  });

  it('re-triggers correction on round-trip locale switches (zh-CN -> en-US -> zh-CN -> en-US) within the same session', async () => {
    const fetchCurrentUser = vi.fn(async () => {
      const target = getActiveLocale();
      return {
        user: makeUser(target === 'en-US' ? 'System' : '系统管理'),
        menusLocale: target,
      };
    });

    function Probe() {
      const auth = useAuth();
      const { setLocale } = useLocale();
      return (
        <div>
          <span data-testid="menu-title">{auth.user?.menus?.[0]?.title ?? 'none'}</span>
          <span data-testid="menus-locale">{auth.menusLocale ?? 'null'}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
          <button type="button" onClick={() => setLocale('zh-CN')}>
            to-zh
          </button>
        </div>
      );
    }

    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: makeUser('系统管理'), menusLocale: 'zh-CN' }}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <Probe />
      </AppProviders>
    );

    const userEvt = userEvent.setup();
    // 1. zh-CN -> en-US
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));
    await waitFor(() => {
      expect(fetchCurrentUser).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('menu-title')).toHaveTextContent('System');
      expect(screen.getByTestId('menus-locale')).toHaveTextContent('en-US');
    });

    // 2. en-US -> zh-CN
    await userEvt.click(screen.getByRole('button', { name: 'to-zh' }));
    await waitFor(() => {
      expect(fetchCurrentUser).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('menu-title')).toHaveTextContent('系统管理');
      expect(screen.getByTestId('menus-locale')).toHaveTextContent('zh-CN');
    });

    // 3. zh-CN -> en-US again (same sessionEpoch & token must still start a fresh correction round)
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));
    await waitFor(() => {
      expect(fetchCurrentUser).toHaveBeenCalledTimes(3);
      expect(screen.getByTestId('menu-title')).toHaveTextContent('System');
      expect(screen.getByTestId('menus-locale')).toHaveTextContent('en-US');
    });
  });

  it('drops obsolete en-US response and obsolete 401 when switching zh-CN -> en-US (pending) -> zh-CN', async () => {
    const warnSpy = vi.spyOn(notify, 'warning').mockImplementation(() => '');
    const enSuccessDeferred = createDeferred<FetchCurrentUserResult>();
    const en401Deferred = createDeferred<FetchCurrentUserResult>();
    let call = 0;

    const fetchCurrentUser = vi.fn(() => {
      call += 1;
      return call === 1 ? enSuccessDeferred.promise : en401Deferred.promise;
    });

    function Probe() {
      const auth = useAuth();
      const { setLocale } = useLocale();
      return (
        <div>
          <span data-testid="status">{auth.status}</span>
          <span data-testid="menu-title">{auth.user?.menus?.[0]?.title ?? 'none'}</span>
          <span data-testid="menus-locale">{auth.menusLocale ?? 'null'}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
          <button type="button" onClick={() => setLocale('zh-CN')}>
            to-zh
          </button>
        </div>
      );
    }

    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: makeUser('系统管理'), menusLocale: 'zh-CN' }}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <Probe />
      </AppProviders>
    );

    const userEvt = userEvent.setup();

    // Case A: zh-CN -> en-US (req #1 pending) -> back to zh-CN (matched, no new request) -> req #1 resolves late
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));
    await waitFor(() => expect(fetchCurrentUser).toHaveBeenCalledTimes(1));

    await userEvt.click(screen.getByRole('button', { name: 'to-zh' }));

    await act(async () => {
      enSuccessDeferred.resolve({ user: makeUser('System'), menusLocale: 'en-US' });
    });

    // Obsolete en-US response MUST NOT overwrite current zh-CN state
    expect(screen.getByTestId('menu-title')).toHaveTextContent('系统管理');
    expect(screen.getByTestId('menus-locale')).toHaveTextContent('zh-CN');
    expect(screen.getByTestId('status')).toHaveTextContent('authenticated');

    // Case B: zh-CN -> en-US (req #2 pending) -> back to zh-CN -> req #2 rejects with 401 late
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));
    await waitFor(() => expect(fetchCurrentUser).toHaveBeenCalledTimes(2));

    await userEvt.click(screen.getByRole('button', { name: 'to-zh' }));

    await act(async () => {
      en401Deferred.reject(new ApiAuthError('Stale 401', 40100, null));
    });

    // Obsolete 401 from cancelled en-US round MUST NOT log out the active zh-CN session
    expect(screen.getByTestId('status')).toHaveTextContent('authenticated');
    expect(screen.getByTestId('menu-title')).toHaveTextContent('系统管理');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('guards against an older correction failure warning after a newer explicit retry succeeds', async () => {
    const warnSpy = vi.spyOn(notify, 'warning').mockImplementation(() => '');
    const oldAttemptDeferred = createDeferred<FetchCurrentUserResult>();
    const retryAttemptDeferred = createDeferred<FetchCurrentUserResult>();
    let call = 0;

    const fetchCurrentUser = vi.fn(() => {
      call += 1;
      return call === 1 ? oldAttemptDeferred.promise : retryAttemptDeferred.promise;
    });

    function Probe() {
      const auth = useAuth();
      const { setLocale } = useLocale();
      const sync = useNavigationLocaleSyncOptional();
      return (
        <div>
          <span data-testid="menu-title">{auth.user?.menus?.[0]?.title ?? 'none'}</span>
          <span data-testid="menus-locale">{auth.menusLocale ?? 'null'}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
          <button type="button" onClick={() => void sync?.retryNavigationLocaleSync()}>
            explicit-retry
          </button>
        </div>
      );
    }

    render(
      <AppProviders
        initialLocale="zh-CN"
        initialSession={{ token: 'tok', user: makeUser('系统管理'), menusLocale: 'zh-CN' }}
        fetchCurrentUser={fetchCurrentUser}
        disableSse
      >
        <Probe />
      </AppProviders>
    );

    const userEvt = userEvent.setup();
    // 1. Trigger automatic correction (gen 1, still pending)
    await userEvt.click(screen.getByRole('button', { name: 'to-en' }));
    await waitFor(() => expect(fetchCurrentUser).toHaveBeenCalledTimes(1));

    // 2. Trigger explicit retry (gen 2) and resolve it successfully BEFORE gen 1 rejects
    await userEvt.click(screen.getByRole('button', { name: 'explicit-retry' }));
    await waitFor(() => expect(fetchCurrentUser).toHaveBeenCalledTimes(2));

    await act(async () => {
      retryAttemptDeferred.resolve({ user: makeUser('System'), menusLocale: 'en-US' });
    });

    await waitFor(() => {
      expect(screen.getByTestId('menu-title')).toHaveTextContent('System');
      expect(screen.getByTestId('menus-locale')).toHaveTextContent('en-US');
    });

    // 3. Now older gen 1 fails late -> MUST NOT emit stale warning toast
    await act(async () => {
      oldAttemptDeferred.reject(new Error('older network timeout'));
    });

    expect(warnSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('menu-title')).toHaveTextContent('System');
  });
});
