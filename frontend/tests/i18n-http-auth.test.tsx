import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, mapBackendAuthUser, useAuth } from '@/common/auth/AuthProvider';
import { createHttpClient } from '@/common/http/client';
import { applyLocaleChange, LOCALE_STORAGE_KEY } from '@/common/i18n';
import { SseClient } from '@/common/sse/client';
import { loginAdmin } from '@/modules/system/api/auth';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('HTTP/SSE Accept-Language propagation and Auth menusLocale metadata', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('injects Accept-Language from localeBridge, allows explicit override, and reads Content-Language + requestLocale snapshot', async () => {
    const seenHeaders: Array<string | null> = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenHeaders.push(headers.get('Accept-Language'));
      return new Response(JSON.stringify({ code: 0, msg: 'ok', data: { ok: true } }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Request-Id': 'req-lang-1',
          'Content-Language': 'en-US',
        },
      });
    });

    const client = createHttpClient({ fetchImpl: fetchMock });

    applyLocaleChange('en-US', { persist: false });
    const res1 = await client.requestWithMeta<{ ok: boolean }>('/api/v1/health');
    expect(seenHeaders[0]).toBe('en-US');
    expect(res1.contentLanguage).toBe('en-US');
    expect(res1.requestLocale).toBe('en-US');

    // Explicit header override takes precedence
    const res2 = await client.requestWithMeta<{ ok: boolean }>('/api/v1/health', {
      headers: { 'Accept-Language': 'zh-CN' },
    });
    expect(seenHeaders[1]).toBe('zh-CN');
    expect(res2.requestLocale).toBe('zh-CN');
  });

  it('falls back to the in-flight requestLocale snapshot when Content-Language is missing or invalid even if active locale changed mid-flight', async () => {
    const d1 = createDeferred<Response>();
    const d2 = createDeferred<Response>();
    let call = 0;

    const fetchMock = vi.fn<typeof fetch>(() => {
      call += 1;
      return call === 1 ? d1.promise : d2.promise;
    });

    const client = createHttpClient({ fetchImpl: fetchMock });

    // Req 1 starts under zh-CN
    applyLocaleChange('zh-CN', { persist: false });
    const p1 = client.requestWithMeta<{ v: number }>('/api/v1/a');

    // Switch to en-US mid-flight and start Req 2
    applyLocaleChange('en-US', { persist: false });
    const p2 = client.requestWithMeta<{ v: number }>('/api/v1/b');

    // Req 2 resolves with valid en-US header
    d2.resolve(
      new Response(JSON.stringify({ code: 0, msg: 'ok', data: { v: 2 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Language': 'en-US' },
      })
    );
    const r2 = await p2;
    expect(r2.contentLanguage).toBe('en-US');
    expect(r2.requestLocale).toBe('en-US');

    // Req 1 resolves late with missing/invalid Content-Language -> must keep its own zh-CN request snapshot, NOT current en-US or Req 2's header
    d1.resolve(
      new Response(JSON.stringify({ code: 0, msg: 'ok', data: { v: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Language': 'fr-FR' },
      })
    );
    const r1 = await p1;
    expect(r1.contentLanguage).toBeNull();
    expect(r1.requestLocale).toBe('zh-CN');
  });

  it('SseClient sends Accept-Language header on connection', async () => {
    applyLocaleChange('en-US', { persist: false });
    const captured: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      captured.push(headers.get('Accept-Language') ?? '');
      return new Response(null, { status: 401 });
    });

    const sse = new SseClient({ token: 'tok-1', fetchImpl: fetchMock });
    sse.start();

    await waitFor(() => {
      expect(captured).toEqual(['en-US']);
    });
    sse.stop();
  });

  it('loginAdmin and AuthProvider preserve menusLocale and map is_custom_title atomically', async () => {
    const loginDeferred = createDeferred<Response>();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => loginDeferred.promise);

    // Issue login under zh-CN, then switch locale to en-US before response returns
    applyLocaleChange('zh-CN', { persist: false });
    const loginPromise = loginAdmin('admin', 'secret');
    applyLocaleChange('en-US', { persist: false });

    loginDeferred.resolve(
      new Response(
        JSON.stringify({
          code: 0,
          msg: 'ok',
          data: {
            access_token: 'tok-abc',
            token_type: 'Bearer',
            expires_in: 3600,
            user: {
              id: 1,
              username: 'admin',
              nickname: 'Admin',
              is_super_admin: true,
              permissions: ['system:user:list'],
              menus: [
                {
                  id: 10,
                  code: 'system',
                  type: 1,
                  title: '系统管理',
                  is_custom_title: false,
                  children: [
                    {
                      id: 11,
                      code: 'system.users',
                      type: 2,
                      title: '人员中心',
                      is_custom_title: true,
                      route_path: '/system/users',
                      permission_code: 'system:user:list',
                      children: [],
                    },
                  ],
                },
              ],
            },
          },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    );

    const loginResult = await loginPromise;
    expect(loginResult.menusLocale).toBe('zh-CN');
    expect(loginResult.user.menus?.[0]?.isCustomTitle).toBe(false);
    expect(loginResult.user.menus?.[0]?.children[0]?.isCustomTitle).toBe(true);

    // Verify mapBackendAuthUser compatibility when is_custom_title is absent
    const legacy = mapBackendAuthUser({
      id: 2,
      username: 'legacy',
      is_super_admin: false,
      permissions: [],
      menus: [{ id: 1, code: 'system', type: 1, title: '系统管理', children: [] }],
    });
    expect(legacy.menus?.[0]?.isCustomTitle).toBe(false);

    // Verify AuthProvider commits user + menusLocale atomically and remains compatible with legacy fixtures
    let authRef: ReturnType<typeof useAuth> | null = null;
    function Probe() {
      const auth = useAuth();
      authRef = auth;
      return <div data-testid="locale">{auth.menusLocale ?? 'null'}</div>;
    }

    render(
      <AuthProvider
        initialToken="legacy-tok"
        initialUser={{ id: '1', username: 'u', permissions: [] }}
      >
        <Probe />
      </AuthProvider>
    );

    expect(screen.getByTestId('locale')).toHaveTextContent('null');

    act(() => {
      authRef?.setSession(loginResult.accessToken, loginResult.user, loginResult.menusLocale);
    });
    expect(screen.getByTestId('locale')).toHaveTextContent('zh-CN');
  });
});
