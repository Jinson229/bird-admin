import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { useAuth, type AuthContextValue } from '@/common/auth/AuthProvider';
import { createHttpClient, httpClient } from '@/common/http/client';
import { ApiAuthError, ApiValidationError } from '@/common/http/errors';

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

describe('HTTP Client', () => {
  it('unpacks { code, msg, data }, injects Authorization, supports custom baseUrl, and reads X-Request-Id header', async () => {
    let capturedUrl = '';
    let capturedAuth: string | null = null;
    let capturedReqId: string | null = null;

    const client = createHttpClient({
      baseUrl: 'https://api.example.com',
      getToken: () => 'jwt-token-123',
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        const h = new Headers(init?.headers);
        capturedAuth = h.get('Authorization');
        capturedReqId = h.get('X-Request-Id');
        return makeJsonResponse(
          { code: 0, msg: 'ok', data: { status: 'ok' } },
          200,
          { 'X-Request-Id': 'resp-trace-999' }
        );
      },
    });

    const result = await client.requestWithMeta<{ status: string }>('/api/v1/health', {
      requestId: 'client-trace-001',
    });

    expect(capturedUrl).toBe('https://api.example.com/api/v1/health');
    expect(capturedAuth).toBe('Bearer jwt-token-123');
    expect(capturedReqId).toBe('client-trace-001');
    expect(result).toEqual({
      data: { status: 'ok' },
      requestId: 'resp-trace-999',
      contentLanguage: null,
      requestLocale: 'zh-CN',
    });
  });

  it('invokes onUnauthorized and throws ApiAuthError on HTTP 401', async () => {
    const onUnauthorized = vi.fn();
    const client = createHttpClient({
      onUnauthorized,
      fetchImpl: async () =>
        makeJsonResponse(
          { code: 40100, msg: 'Token expired', data: null },
          401,
          { 'X-Request-Id': 'req-401-01' }
        ),
    });

    await expect(client.get('/api/v1/protected')).rejects.toThrow(ApiAuthError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(onUnauthorized.mock.calls[0]?.[0]?.requestId).toBe('req-401-01');
  });

  it('throws ApiValidationError with field-level errors and requestId on HTTP 422', async () => {
    const client = createHttpClient({
      fetchImpl: async () =>
        makeJsonResponse(
          {
            code: 42200,
            msg: 'Invalid pagination',
            data: null,
            errors: { page_size: ['Must not exceed 100'] },
          },
          422,
          { 'X-Request-Id': 'req-422-01' }
        ),
    });

    try {
      await client.get('/api/v1/users?page_size=200');
      expect.unreachable('Expected ApiValidationError');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiValidationError);
      const valErr = error as ApiValidationError;
      expect(valErr.errors).toEqual({ page_size: ['Must not exceed 100'] });
      expect(valErr.requestId).toBe('req-422-01');
    }
  });
});

describe('TanStack Query race-safe queries and mutation double-submit guard', () => {
  afterEach(() => {
    cleanup();
  });

  it('aborts stale query and prevents slow earlier response from overwriting newer filter result', async () => {
    const abortedKeywords: string[] = [];
    const resolvers: Record<string, (val: string) => void> = {};

    function SearchProbe() {
      const [keyword, setKeyword] = useState<string | null>(null);
      const query = useQuery({
        queryKey: ['probe', 'search', keyword] as const,
        enabled: keyword !== null,
        queryFn: ({ signal }) => {
          const current = keyword ?? '';
          signal.addEventListener('abort', () => {
            abortedKeywords.push(current);
          });
          return new Promise<string>((resolve) => {
            resolvers[current] = resolve;
          });
        },
      });

      return (
        <div>
          <span data-testid="result">{query.data ?? 'none'}</span>
          <button type="button" onClick={() => setKeyword('slow-A')}>
            Load A
          </button>
          <button type="button" onClick={() => setKeyword('fast-B')}>
            Load B
          </button>
        </div>
      );
    }

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <SearchProbe />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole('button', { name: 'Load A' }));
    await user.click(screen.getByRole('button', { name: 'Load B' }));

    expect(abortedKeywords).toContain('slow-A');

    await act(async () => {
      resolvers['fast-B']?.('Result B');
    });
    await waitFor(() => {
      expect(screen.getByTestId('result')).toHaveTextContent('Result B');
    });

    await act(async () => {
      resolvers['slow-A']?.('Stale Result A');
    });
    expect(screen.getByTestId('result')).toHaveTextContent('Result B');
  });

  it('prevents duplicate submissions while mutation is pending and unlocks after completion or failure', async () => {
    let callCount = 0;
    let releaseFirst: (() => void) | null = null;
    const mutationKey = ['probe', 'submit'] as const;

    function SubmitProbe() {
      const queryClient = useQueryClient();
      const [status, setStatus] = useState('idle');
      const mutation = useMutation({
        mutationKey,
        mutationFn: async () => {
          callCount += 1;
          if (callCount === 1) {
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
            setStatus('done-1');
            return;
          }
          setStatus('failed-2');
          throw new Error('boom');
        },
      });

      const handleClick = () => {
        if (mutation.isPending || queryClient.isMutating({ mutationKey }) > 0) {
          return;
        }
        void mutation.mutateAsync().catch(() => undefined);
      };

      return (
        <div>
          <span data-testid="status">{status}</span>
          <span data-testid="submitting">{String(mutation.isPending)}</span>
          <button type="button" disabled={mutation.isPending} onClick={handleClick}>
            Submit
          </button>
        </div>
      );
    }

    const queryClient = new QueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <SubmitProbe />
      </QueryClientProvider>
    );

    const btn = screen.getByRole('button', { name: 'Submit' });
    await user.click(btn);
    await user.click(btn);
    await user.click(btn);

    expect(callCount).toBe(1);
    expect(screen.getByTestId('submitting')).toHaveTextContent('true');
    expect(btn).toBeDisabled();

    await act(async () => {
      releaseFirst?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('submitting')).toHaveTextContent('false');
      expect(screen.getByTestId('status')).toHaveTextContent('done-1');
    });

    await user.click(btn);
    await waitFor(() => {
      expect(callCount).toBe(2);
      expect(screen.getByTestId('submitting')).toHaveTextContent('false');
      expect(screen.getByTestId('status')).toHaveTextContent('failed-2');
    });
  });
});

describe('Default shared httpClient auth lifecycle integration', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('automatically attaches active AuthProvider token and clears session on HTTP 401', async () => {
    let latestAuth: AuthContextValue | null = null;

    function AuthObserver() {
      latestAuth = useAuth();
      return null;
    }

    render(
      <AppProviders
        initialToken="session-token-xyz"
        initialUser={{ id: '7', username: 'admin', permissions: ['system:user:list'] }}
      >
        <AuthObserver />
      </AppProviders>
    );

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({ code: 0, msg: 'ok', data: { ping: true } }, 200, { 'X-Request-Id': 'req-auth-ok' })
      )
      .mockResolvedValueOnce(
        makeJsonResponse({ code: 40100, msg: 'Session expired', data: null }, 401, { 'X-Request-Id': 'req-auth-401' })
      );

    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      const data = await httpClient.get<{ ping: boolean }>('/api/v1/probe');
      expect(data).toEqual({ ping: true });
    });

    const firstHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(firstHeaders.get('Authorization')).toBe('Bearer session-token-xyz');
    expect((latestAuth as AuthContextValue | null)?.isAuthenticated).toBe(true);

    await act(async () => {
      await expect(httpClient.get('/api/v1/probe')).rejects.toThrow(ApiAuthError);
    });

    expect((latestAuth as AuthContextValue | null)?.isAuthenticated).toBe(false);
    expect((latestAuth as AuthContextValue | null)?.user).toBeNull();
    expect((latestAuth as AuthContextValue | null)?.token).toBeNull();
  });
});
