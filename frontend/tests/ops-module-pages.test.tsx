import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, type AuthUser } from '@/common/auth/AuthProvider';
import { RouteGuard } from '@/common/auth/RouteGuard';
import { formatJsonPayloadSafely } from '@/modules/ops/components/LogDetailDialog';
import { LoginLogsPage } from '@/modules/ops/pages/LoginLogsPage';
import { OperationLogsPage } from '@/modules/ops/pages/OperationLogsPage';
import { ServerMonitorPage } from '@/modules/ops/pages/ServerMonitorPage';

const originalFetch = globalThis.fetch;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function okEnvelope<T>(data: T, requestId = 'req-ops-ok'): Response {
  return new Response(JSON.stringify({ code: 0, msg: 'ok', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
  });
}

function errorEnvelope(status: number, msg: string, requestId = 'req-ops-err'): Response {
  return new Response(JSON.stringify({ code: status * 100, msg, data: null }), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
  });
}

function makeAuthUser(permissions: readonly string[], isSuperAdmin = false): AuthUser {
  return {
    id: '1',
    username: 'opsadmin',
    nickname: '运维管理员',
    email: null,
    phone: null,
    deptId: null,
    deptName: null,
    isSuperAdmin,
    permissions,
    menus: [],
    dataScope: { all: true, deptIds: [], selfOnly: false },
  };
}

function renderWithProviders(
  ui: React.ReactElement,
  permissions: readonly string[],
  initialEntry = '/'
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider initialSession={{ token: 'test-token', user: makeAuthUser(permissions) }}>
        <MemoryRouter initialEntries={[initialEntry]}>{ui}</MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

describe('ops module pages (end-to-end through httpClient & real /api/v1/ops/* URLs)', () => {
  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('formats valid JSON payloads and safely falls back to plain text on malformed input', () => {
    expect(formatJsonPayloadSafely('{"password":"***","name":"demo"}')).toBe(
      '{\n  "password": "***",\n  "name": "demo"\n}'
    );
    expect(formatJsonPayloadSafely('raw-non-json-text')).toBe('raw-non-json-text');
    expect(formatJsonPayloadSafely(null)).toBe('-');
  });

  it('LoginLogsPage renders loading/error/retry, aborts in-flight stale search out-of-order responses, enforces time range guard, and hides detail without view permission', async () => {
    const requestedUrls: string[] = [];
    const signals: Array<AbortSignal | null | undefined> = [];
    const firstPending = createDeferred<Response>();
    const staleSearchPending = createDeferred<Response>();
    let callCount = 0;

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      signals.push(init?.signal);
      callCount += 1;

      if (callCount === 1) {
        return firstPending.promise;
      }
      if (callCount === 2) {
        // 第 2 次重试后返回一条正常数据
        return Promise.resolve(
          okEnvelope({
            items: [
              {
                id: '9007199254740993',
                user_id: '1',
                username: 'alice',
                nickname: '爱丽丝',
                action: 'login',
                status: 1,
                reason: '',
                client_ip: '127.0.0.1',
                request_id: 'req-login-1',
                created_at: '2026-12-07T08:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          })
        );
      }
      if (url.includes('username=slow_old')) {
        // R1 慢搜索请求（将被后发的 R2 取消并模拟乱序晚返回）
        return staleSearchPending.promise;
      }
      // R2 快搜索请求立刻返回新结果
      return Promise.resolve(
        okEnvelope({
          items: [
            {
              id: '9007199254740994',
              user_id: '2',
              username: 'fresh_winner',
              nickname: '最新命中',
              action: 'login',
              status: 1,
              reason: '',
              client_ip: '10.0.0.5',
              request_id: 'req-login-fresh',
              created_at: '2026-12-07T09:00:00+08:00',
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        })
      );
    }) as typeof fetch;

    renderWithProviders(<LoginLogsPage />, ['ops:login-log:list']);

    // 1. 加载态
    expect(screen.getByText('正在加载登录日志...')).toBeInTheDocument();

    // 2. 首次报错 -> 错误态 + X-Request-Id + 重试恢复
    firstPending.resolve(errorEnvelope(500, 'Login logs unavailable', 'req-login-err'));
    expect(await screen.findByText('加载登录日志失败')).toBeInTheDocument();
    expect(screen.getByText(/req-login-err/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByText('alice')).toBeInTheDocument();
    expect(screen.getByText('9007199254740993')).toBeInTheDocument();
    expect(requestedUrls[0]).toMatch(/^\/api\/v1\/ops\/login-logs\?/);
    expect(screen.queryByRole('button', { name: '详情' })).not.toBeInTheDocument();
    expect(screen.getByText('共 1 条，第 1 / 1 页')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '上一页' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: '下一页' })).toHaveAttribute('aria-disabled', 'true');
    // 无 view 权限时整列「操作」隐藏（表头与单元格均不渲染）
    expect(screen.queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument();

    // 3. 起止时间倒挂在前端直接拦截，不发请求（同日微调开始时间晚于结束时间）
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.click(await screen.findByRole('button', { name: '昨天' }));
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    fireEvent.change(await screen.findByLabelText('开始时间'), { target: { value: '12:00:00' } });
    fireEvent.change(screen.getByLabelText('结束时间'), { target: { value: '09:00:00' } });
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('结束时间不能早于开始时间');
    expect(requestedUrls).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '清空时间范围' }));

    // 4. 在途乱序竞态：先触发 R1 (slow_old) 悬而未决，紧接着触发 R2 (fresh_winner) 快速返回
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'slow_old' } });
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() => expect(requestedUrls).toHaveLength(3));

    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'fresh_winner' } });
    fireEvent.click(screen.getByRole('button', { name: '查询' }));

    expect(await screen.findByText('fresh_winner')).toBeInTheDocument();
    // 即使 R1 旧请求此时延迟 resolve，绝不能覆盖 R2 新结果
    expect(signals[2]).toBeInstanceOf(AbortSignal);
    staleSearchPending.resolve(
      okEnvelope({
        items: [
          {
            id: '9007199254740999',
            user_id: '9',
            username: 'stale_zombie_user',
            nickname: '过期数据',
            action: 'login',
            status: 1,
            reason: '',
            client_ip: '10.0.0.9',
            request_id: 'req-stale',
            created_at: '2026-12-07T07:00:00+08:00',
          },
        ],
        total: 1,
        page: 1,
        page_size: 20,
      })
    );
    await waitFor(() => {
      expect(screen.getByText('fresh_winner')).toBeInTheDocument();
      expect(screen.queryByText('stale_zombie_user')).not.toBeInTheDocument();
    });
  });

  it('LoginLogsPage supports page_size switching, query retention, reset defaults, draft clear without query, time format and empty placeholders', async () => {
    const user = userEvent.setup();
    const requestedUrls: string[] = [];

    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      const params = new URL(url, 'http://localhost').searchParams;
      return Promise.resolve(
        okEnvelope({
          items: [
            {
              id: '1',
              user_id: '1',
              username: '',
              nickname: '',
              action: 'logout',
              status: 1,
              reason: '',
              client_ip: '',
              request_id: 'req-empty',
              created_at: '2026-12-07T08:00:00+08:00',
            },
          ],
          total: 120,
          page: Number(params.get('page') ?? 1),
          page_size: Number(params.get('page_size') ?? 20),
        })
      );
    }) as typeof fetch;

    renderWithProviders(<LoginLogsPage />, ['ops:login-log:list', 'ops:login-log:view']);

    expect(await screen.findByText('共 120 条，第 1 / 6 页')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '操作' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '详情' })).toBeInTheDocument();
    // 统一 YYYY-MM-DD HH:mm:ss 时间格式与 — 空值占位
    expect(screen.getByText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);

    // 文本筛选框一键清除仅更新草稿，不自动发起查询
    const usernameInput = screen.getByLabelText('用户名');
    fireEvent.change(usernameInput, { target: { value: 'draft_user' } });
    expect(usernameInput).toHaveValue('draft_user');
    const requestCountBeforeClear = requestedUrls.length;
    fireEvent.click(screen.getByRole('button', { name: '清除用户名筛选' }));
    expect(usernameInput).toHaveValue('');
    expect(requestedUrls).toHaveLength(requestCountBeforeClear);

    // 切换 page_size=50 立即以 page=1 重新查询
    await user.click(screen.getByRole('combobox', { name: '每页条数' }));
    await user.click(await screen.findByRole('option', { name: '50' }));
    await waitFor(() => {
      const last = new URLSearchParams((requestedUrls.at(-1) ?? '').split('?')[1] ?? '');
      expect(last.get('page')).toBe('1');
      expect(last.get('page_size')).toBe('50');
    });

    // 翻到第 2 页后点击查询：保留 page_size=50 且回到第一页
    await user.click(screen.getByRole('button', { name: '第 2 页' }));
    await waitFor(() => expect(requestedUrls.at(-1)).toContain('page=2'));
    fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'alice' } });
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      const last = new URLSearchParams((requestedUrls.at(-1) ?? '').split('?')[1] ?? '');
      expect(last.get('page')).toBe('1');
      expect(last.get('page_size')).toBe('50');
      expect(last.get('username')).toBe('alice');
    });

    // 重置恢复默认 page=1、page_size=20 并清空筛选
    await user.click(screen.getByRole('button', { name: '重置' }));
    await waitFor(() => {
      const last = new URLSearchParams((requestedUrls.at(-1) ?? '').split('?')[1] ?? '');
      expect(last.get('page')).toBe('1');
      expect(last.get('page_size')).toBe('20');
      expect(last.get('username')).toBeNull();
    });
  });

  it('OperationLogsPage hides the whole action column when account lacks view permission', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(
        okEnvelope({
          items: [
            {
              id: '1',
              user_id: '1',
              username: 'operator',
              nickname: '操作员',
              method: 'POST',
              path: '/api/v1/system/users',
              route_name: null,
              permission_code: 'system:user:create',
              action_label: '新建管理员',
              http_status: 200,
              response_code: 0,
              duration_ms: 12,
              client_ip: '10.0.0.8',
              request_id: 'req-op-1',
              created_at: '2026-12-07T09:00:00+08:00',
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        })
      )
    ) as typeof fetch;

    renderWithProviders(<OperationLogsPage />, ['ops:operation-log:list']);

    expect(await screen.findByText('新建管理员')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '详情' })).not.toBeInTheDocument();
    // 无 view 权限时仅保留「操作」动作列，最右侧行操作列整列隐藏
    expect(screen.getAllByRole('columnheader', { name: '操作' })).toHaveLength(1);
    expect(screen.getAllByRole('columnheader')).toHaveLength(7);
  });

  it('OperationLogsPage renders loading/error/retry, opens detail dialog with formatted JSON and plain-text fallback', async () => {
    const requestedUrls: string[] = [];
    const firstPending = createDeferred<Response>();
    let listCallCount = 0;

    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url === '/api/v1/ops/operation-logs/101') {
        return Promise.resolve(
          okEnvelope({
            id: '101',
            user_id: '1',
            username: 'admin',
            nickname: '超级管理员',
            method: 'POST',
            path: '/api/v1/system/users',
            route_name: 'system.users.store',
            permission_code: 'system:user:create',
            action_label: '新建管理员',
            http_status: 200,
            response_code: 0,
            duration_ms: 23,
            client_ip: '10.0.0.1',
            request_id: 'req-op-101',
            created_at: '2026-12-07T09:00:00+08:00',
            request_query: 'unparseable-fallback-text',
            request_body: '{"username":"bob","password":"***","email":"***"}',
            error_message: '',
            user_agent: 'Mozilla/5.0',
          })
        );
      }

      listCallCount += 1;
      if (listCallCount === 1) {
        return firstPending.promise;
      }

      return Promise.resolve(
        okEnvelope({
          items: [
            {
              id: '101',
              user_id: '1',
              username: 'admin',
              nickname: '超级管理员',
              method: 'POST',
              path: '/api/v1/system/users',
              route_name: 'system.users.store',
              permission_code: 'system:user:create',
              action_label: '新建管理员',
              http_status: 200,
              response_code: 0,
              duration_ms: 23,
              client_ip: '10.0.0.1',
              request_id: 'req-op-101',
              created_at: '2026-12-07T09:00:00+08:00',
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        })
      );
    }) as typeof fetch;

    renderWithProviders(<OperationLogsPage />, [
      'ops:operation-log:list',
      'ops:operation-log:view',
    ]);

    // 加载态 -> 错误态 + 重试 -> 正常列表 -> 详情弹窗
    expect(screen.getByText('正在加载操作日志...')).toBeInTheDocument();
    firstPending.resolve(errorEnvelope(503, 'Op logs failed', 'req-op-err'));
    expect(await screen.findByText('加载操作日志失败')).toBeInTheDocument();
    expect(screen.getByText(/req-op-err/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('新建管理员')).toBeInTheDocument();
    expect(requestedUrls[0]).toMatch(/^\/api\/v1\/ops\/operation-logs\?/);

    fireEvent.click(screen.getByRole('button', { name: '详情' }));
    expect(await screen.findByText('操作日志详情')).toBeInTheDocument();
    await waitFor(() => {
      expect(requestedUrls).toContain('/api/v1/ops/operation-logs/101');
      expect(screen.getByTestId('detail-request-query').textContent).toBe(
        'unparseable-fallback-text'
      );
      expect(screen.getByTestId('detail-request-body').textContent).toContain('"password": "***"');
      expect(screen.getByTestId('detail-request-body').textContent).toContain('"email": "***"');
    });
  });

  it('ServerMonitorPage renders loading, error retry, in-flight refresh disable + AbortSignal, degraded badges, and 403 guard', async () => {
    let callCount = 0;
    const requestedUrls: string[] = [];
    const signals: Array<AbortSignal | null | undefined> = [];
    const initialPending = createDeferred<Response>();
    const manualRefreshPending = createDeferred<Response>();

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      signals.push(init?.signal);
      callCount += 1;

      if (callCount === 1) {
        return initialPending.promise;
      }
      if (callCount === 2) {
        return Promise.resolve(
          okEnvelope({
            runtime: {
              php_version: '8.5.13',
              sapi: 'cli',
              os: 'Linux',
              timezone: 'Asia/Shanghai',
              server_time: '2026-12-07T10:00:00+08:00',
              worker_memory_bytes: 20971520,
              worker_peak_memory_bytes: 31457280,
              memory_limit: '256M',
              worker_uptime_seconds: 125,
            },
            disk: {
              total_bytes: null,
              free_bytes: null,
              used_bytes: null,
              usage_percent: null,
            },
            dependencies: {
              mysql: { status: 'error', latency_ms: null, version: null },
              redis: { status: 'ok', latency_ms: 2, version: '7.2.4' },
            },
          })
        );
      }
      return manualRefreshPending.promise;
    }) as typeof fetch;

    const { unmount } = renderWithProviders(<ServerMonitorPage />, ['ops:server:view']);

    // 1. 加载态
    expect(screen.getByText('正在检测服务运行态...')).toBeInTheDocument();
    expect(requestedUrls[0]).toBe('/api/v1/ops/server');

    // 2. 错误态 -> 重试成功展示指标与降级徽章
    initialPending.resolve(errorEnvelope(503, 'Backend timeout', 'req-srv-err'));
    expect(await screen.findByText('加载服务运行态失败')).toBeInTheDocument();
    expect(screen.getByText(/req-srv-err/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('当前 Worker 进程')).toBeInTheDocument();
    expect(screen.getByText('宿主机磁盘空间')).toBeInTheDocument();
    expect(screen.getByText('8.5.13')).toBeInTheDocument();
    expect(screen.getByText('异常')).toBeInTheDocument();
    expect(screen.getByText('正常')).toBeInTheDocument();
    expect(screen.getByText('2 ms')).toBeInTheDocument();

    // 3. 点击手动刷新：在途请求期间刷新按钮禁用，卸载时触发 AbortSignal 中止防泄漏
    const refreshBtn = screen.getByRole('button', { name: '刷新' });
    fireEvent.click(refreshBtn);
    await waitFor(() => {
      expect(callCount).toBe(3);
      expect(refreshBtn).toBeDisabled();
    });
    expect(signals[2]).toBeInstanceOf(AbortSignal);
    expect(signals[2]?.aborted).toBe(false);
    unmount();
    expect(signals[2]?.aborted).toBe(true);

    // 4. 无 ops:server:view 权限访问受 RouteGuard 拦截为 403
    cleanup();
    renderWithProviders(
      <Routes>
        <Route
          path="/ops/server"
          element={
            <RouteGuard permission="ops:server:view">
              <ServerMonitorPage />
            </RouteGuard>
          }
        />
      </Routes>,
      ['ops:login-log:list'],
      '/ops/server'
    );
    expect(await screen.findByText(/403/)).toBeInTheDocument();
  });
});
