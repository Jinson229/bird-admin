import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { AppRoutes } from '@/app/router';
import { AUTH_TOKEN_STORAGE_KEY } from '@/common/auth/AuthProvider';
import { createModuleRegistry } from '@/common/module/registry';
import { appModules } from '@/modules';
import { UserFormDialog } from '@/modules/system/components/UserFormDialog';

function jsonResponse(payload: unknown, status = 200, requestId = 'req-test-1'): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId,
    },
  });
}

async function openRowAction(
  user: ReturnType<typeof userEvent.setup>,
  username: string,
  actionName: string
) {
  await user.click(screen.getByRole('button', { name: `操作 ${username}` }));
  await user.click(await screen.findByRole('menuitem', { name: actionName }));
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  toast.dismiss();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('System module LoginPage and ChangePasswordDialog', () => {
  it('validates login locally, displays 429 rate limit, locks double submit, maps is_super_admin, and redirects safely', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);

    const loginDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    let loginCalls = 0;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.endsWith('/api/v1/auth/login')) {
        loginCalls += 1;
        if (loginCalls === 1) {
          return Promise.resolve(
            jsonResponse({ code: 42900, msg: 'Too many attempts', data: null }, 429)
          );
        }
        return new Promise<Response>((resolve) => {
          loginDeferred.resolve = resolve;
        });
      }

      if (url.includes('/api/v1/system/users')) {
        return Promise.resolve(
          jsonResponse({
            code: 0,
            msg: 'ok',
            data: { items: [], total: 0, page: 1, page_size: 20 },
          })
        );
      }

      return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
    });

    render(
      <AppProviders disableAutoHydrate>
        <MemoryRouter initialEntries={['/login?redirect=%2Fsystem%2Fusers']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 1. 空提交触发本地 Zod 校验
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByText('请输入用户名')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. 首次提交返回 429 限流提示
    await user.type(screen.getByLabelText('用户名'), 'admin');
    await user.type(screen.getByLabelText('密码'), 'AdminPass#2026');
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByText(/登录失败次数过多/)).toBeInTheDocument();

    // 3. 再次提交并连续双击，useMutation 防重保证只发起一次登录请求
    const submitBtn = screen.getByRole('button', { name: '登录' });
    await user.click(submitBtn);
    await user.click(submitBtn);
    expect(loginCalls).toBe(2);
    expect(submitBtn).toBeDisabled();

    // 4. 返回超级管理员载荷（is_super_admin: true），自动回跳 /system/users 并通过权限守卫
    loginDeferred.resolve?.(
      jsonResponse({
        code: 0,
        msg: 'ok',
        data: {
          access_token: 'super-token-123',
          token_type: 'Bearer',
          expires_in: 86400,
          user: {
            id: 1,
            username: 'admin',
            nickname: '总管理员',
            email: null,
            phone: null,
            dept_id: null,
            status: 1,
            is_super_admin: true,
            permissions: [],
            last_login_at: '2026-12-04T12:00:00+08:00',
          },
        },
      })
    );

    expect(await screen.findByText('暂无管理员数据')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /新建管理员/ })).toBeInTheDocument();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('super-token-123');
  });

  it('navigates to ProfilePage from account dropdown menu, maps password 422 errors, and clears session + cache on success', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    const queryClient = new QueryClient();
    queryClient.setQueryData(['system', 'users'], { items: [{ id: 1 }] });

    let pwdCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/v1/auth/profile')) {
        return Promise.resolve(
          jsonResponse({
            code: 0,
            msg: 'ok',
            data: {
              id: 1,
              username: 'admin',
              nickname: '总管理员',
              email: 'admin@example.com',
              phone: '13800138000',
              remark: '系统负责人',
              dept_id: null,
              dept_name: null,
              status: 1,
              is_super_admin: true,
              roles: [],
              data_scope: { all: true, self_only: false, dept_ids: [] },
              last_login_at: '2026-12-13T10:00:00+08:00',
              last_login_ip: '127.0.0.1',
              created_at: '2026-12-01T08:00:00+08:00',
              updated_at: '2026-12-13T10:00:00+08:00',
            },
          })
        );
      }
      if (url.endsWith('/api/v1/auth/sessions')) {
        return Promise.resolve(
          jsonResponse({
            code: 0,
            msg: 'ok',
            data: { items: [] },
          })
        );
      }
      if (url.endsWith('/api/v1/auth/password')) {
        pwdCalls += 1;
        if (pwdCalls === 1) {
          return Promise.resolve(
            jsonResponse(
              {
                code: 42200,
                msg: 'Current password is incorrect',
                data: null,
                errors: { current_password: ['原密码不正确'] },
              },
              422
            )
          );
        }
        return Promise.resolve(jsonResponse({ code: 0, msg: 'Password updated', data: null }));
      }
      return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: null }));
    });

    render(
      <AppProviders
        queryClient={queryClient}
        initialSession={{
          token: 'tok-active',
          user: { id: '1', username: 'admin', nickname: '总管理员', permissions: [], isSuperAdmin: true },
        }}
      >
        <MemoryRouter initialEntries={['/']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.click(screen.getByRole('button', { name: '账号菜单' }));
    expect(screen.queryByRole('menuitem', { name: '修改密码' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('menuitem', { name: '个人中心' }));
    expect(await screen.findByRole('heading', { name: '个人中心' })).toBeInTheDocument();

    await user.type(await screen.findByLabelText('当前密码'), 'WrongOld#1');
    await user.type(screen.getByLabelText('新密码'), 'NewStrong#2026');
    await user.type(screen.getByLabelText('确认新密码'), 'NewStrong#2026');
    await user.click(screen.getByRole('button', { name: '确认修改密码' }));

    // 首次返回 422 字段回填
    expect(await screen.findByText('原密码不正确')).toBeInTheDocument();

    // 修正后再次提交成功，清理会话与查询缓存并跳登录页
    await user.clear(screen.getByLabelText('当前密码'));
    await user.type(screen.getByLabelText('当前密码'), 'CorrectOld#1');
    await user.click(screen.getByRole('button', { name: '确认修改密码' }));

    expect(await screen.findByText('bird-admin 管理后台登录')).toBeInTheDocument();
    expect(queryClient.getQueryData(['system', 'users'])).toBeUndefined();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
  });
});

describe('System module UsersPage states, permissions, race-safe filtering, create null semantics, and confirm lock', () => {
  it('hides unauthorized buttons/row actions for read-only users and handles error-to-retry + race-safe filtering + Base UI select labels', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);

    const abortedUrls: string[] = [];
    let callCount = 0;
    const firstSlowDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/v1/system/depts/options') || url.includes('/api/v1/system/roles/options')) {
        return Promise.resolve(jsonResponse({ code: 0, msg: 'ok', data: [] }));
      }
      callCount += 1;

      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          abortedUrls.push(url);
        });
      }

      // 第 1 次请求模拟 500 错误态
      if (callCount === 1) {
        return Promise.resolve(
          jsonResponse({ code: 50000, msg: 'Backend timeout', data: null }, 500, 'req-list-500')
        );
      }

      // 第 2 次（点击重试后）挂起慢响应，用来验证快速筛选时的请求取消与竞态保护
      if (callCount === 2) {
        return new Promise<Response>((resolve) => {
          firstSlowDeferred.resolve = resolve;
        });
      }

      // 第 3 次（筛选 alice）快速返回最新数据
      return Promise.resolve(
        jsonResponse({
          code: 0,
          msg: 'ok',
          data: {
            items: [
              {
                id: 2,
                username: 'alice',
                nickname: 'Alice Ops',
                email: 'alice@example.com',
                phone: null,
                dept_id: null,
                status: 1,
                is_super_admin: false,
                remark: '',
                last_login_at: '2026-12-04T10:00:00+08:00',
                last_login_ip: '127.0.0.1',
                created_at: '2026-12-01T08:00:00+08:00',
                updated_at: '2026-12-04T10:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          },
        })
      );
    });

    render(
      <AppProviders
        disableSse
        initialSession={{
          token: 'readonly-tok',
          user: { id: '2', username: 'viewer', permissions: ['system:user:list'], isSuperAdmin: false },
        }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    // 1. 仅具备 system:user:list 时不渲染新建按钮，且 Base UI Select 正确渲染中文标签
    expect(screen.queryByRole('button', { name: /新建管理员/ })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '按状态筛选' })).toHaveTextContent('全部状态');
    expect(screen.getByRole('combobox', { name: '排序字段' })).toHaveTextContent('按 ID 排序');
    expect(screen.getByRole('combobox', { name: '排序方向' })).toHaveTextContent('降序');

    // 2. 错误态呈现 Request ID 并支持重试
    expect(await screen.findByText('加载管理员列表失败')).toBeInTheDocument();
    expect(screen.getByText('Request ID: req-list-500')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(callCount).toBe(2));

    // 3. 在慢请求未返回时触发新筛选搜索，旧查询被中止且旧响应不得覆盖新结果
    await user.type(screen.getByLabelText('按用户名筛选'), 'alice');
    await user.click(screen.getByRole('button', { name: /查询/ }));

    expect(await screen.findByText('Alice Ops')).toBeInTheDocument();
    expect(abortedUrls.length).toBeGreaterThanOrEqual(1);

    // 即使旧慢请求此时才返回不同记录，也不得覆盖 alice 的筛选结果
    firstSlowDeferred.resolve?.(
      jsonResponse({
        code: 0,
        msg: 'ok',
        data: {
          items: [
            {
              id: 99,
              username: 'stale_user',
              nickname: 'Stale User',
              email: null,
              phone: null,
              dept_id: null,
              status: 1,
              is_super_admin: false,
              remark: '',
              last_login_at: null,
              last_login_ip: null,
              created_at: '2026-12-01T08:00:00+08:00',
              updated_at: '2026-12-01T08:00:00+08:00',
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        },
      })
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Ops')).toBeInTheDocument();
      expect(screen.queryByText('Stale User')).not.toBeInTheDocument();
    });

    // 只读用户不渲染行级操作下拉触发器，也不暴露写操作按钮
    expect(screen.queryByRole('button', { name: '操作 alice' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '删除' })).not.toBeInTheDocument();
  });

  it('submits explicit null for empty optional fields on create and guards delete with AlertDialog confirmation', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);

    const createPayloads: Array<Record<string, unknown>> = [];
    let deleteCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';

      if (method === 'POST' && url.endsWith('/api/v1/system/users')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        createPayloads.push(parsed);
        return Promise.resolve(
          jsonResponse({
            code: 0,
            msg: 'ok',
            data: {
              id: 10,
              username: parsed.username,
              nickname: parsed.nickname,
              email: parsed.email,
              phone: parsed.phone,
              dept_id: null,
              status: 1,
              is_super_admin: false,
              remark: '',
              last_login_at: null,
              last_login_ip: null,
              created_at: '2026-12-04T12:00:00+08:00',
              updated_at: '2026-12-04T12:00:00+08:00',
            },
          })
        );
      }

      if (method === 'DELETE' && url.endsWith('/api/v1/system/users/2')) {
        deleteCalls += 1;
        return Promise.resolve(jsonResponse({ code: 0, msg: 'User deleted', data: null }));
      }

      return Promise.resolve(
        jsonResponse({
          code: 0,
          msg: 'ok',
          data: {
            items: [
              {
                id: 2,
                username: 'bob',
                nickname: 'Bob',
                email: null,
                phone: null,
                dept_id: null,
                status: 1,
                is_super_admin: false,
                remark: '',
                last_login_at: null,
                last_login_ip: null,
                created_at: '2026-12-01T08:00:00+08:00',
                updated_at: '2026-12-01T08:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          },
        })
      );
    });

    render(
      <AppProviders
        initialSession={{
          token: 'super-tok',
          user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true },
        }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Bob')).toBeInTheDocument();

    // 1. 新建管理员：留空 email / phone 提交时必须显式发送 null 而非空字符串 ""
    await user.click(screen.getByRole('button', { name: /新建管理员/ }));
    await user.type(screen.getByLabelText('用户名'), 'charlie');
    await user.type(screen.getByLabelText('初始密码'), 'CharliePass#1');
    await user.type(screen.getByLabelText('昵称'), 'Charlie');
    await user.click(screen.getByRole('button', { name: '确认创建' }));

    await waitFor(() => expect(createPayloads).toHaveLength(1));
    expect(createPayloads[0]?.email).toBeNull();
    expect(createPayloads[0]?.phone).toBeNull();
    expect(await screen.findByText('管理员创建成功')).toBeInTheDocument();

    // 2. 删除通过行操作 DropdownMenu 打开标准 AlertDialog 二次确认
    await openRowAction(user, 'bob', '删除');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('确认删除管理员')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(deleteCalls).toBe(1));
    expect(await screen.findByText('已删除管理员「bob」')).toBeInTheDocument();
  });

  it('renders 401, 422 field errors, and 503 service unavailable errors on LoginPage', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);

    let call = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      call += 1;
      if (call === 1) {
        return Promise.resolve(jsonResponse({ code: 40100, msg: 'Invalid username or password', data: null }, 401));
      }
      if (call === 2) {
        return Promise.resolve(
          jsonResponse(
            {
              code: 42200,
              msg: 'Validation failed',
              data: null,
              errors: { username: ['用户名格式不合法'] },
            },
            422
          )
        );
      }
      return Promise.resolve(jsonResponse({ code: 50300, msg: 'Session store down', data: null }, 503));
    });

    render(
      <AppProviders disableAutoHydrate>
        <MemoryRouter initialEntries={['/login']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    await user.type(screen.getByLabelText('用户名'), 'admin');
    await user.type(screen.getByLabelText('密码'), 'WrongPass#1');

    // 401 密码错误
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByText('Invalid username or password')).toBeInTheDocument();

    // 422 字段明细回填
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByText('用户名格式不合法')).toBeInTheDocument();

    // 503 服务不可用
    await user.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByText(/认证服务暂时不可用/)).toBeInTheDocument();
  });

  it('W2 regression: blocks ESC, backdrop, close button during pending create/edit and retains lifted useMutation lock across forced close/reopen', async () => {
    const user = userEvent.setup();
    const createDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          createDeferred.resolve = resolve;
        })
    );

    function ControlledDialogHarness() {
      const [open, setOpen] = useState(true);
      return (
        <AppProviders disableAutoHydrate>
          <button type="button" onClick={() => setOpen(false)}>
            强制关闭
          </button>
          <button type="button" onClick={() => setOpen(true)}>
            重新打开
          </button>
          <UserFormDialog open={open} editingUser={null} onOpenChange={setOpen} onSaved={() => {}} />
        </AppProviders>
      );
    }

    render(<ControlledDialogHarness />);

    await user.type(screen.getByLabelText('用户名'), 'lock_tester');
    await user.type(screen.getByLabelText('初始密码'), 'StrongPass#2026');
    await user.type(screen.getByLabelText('昵称'), 'Lock Tester');
    await user.click(screen.getByRole('button', { name: '确认创建' }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /创建中/ })).toBeDisabled();

    // 提交期间 ESC、遮罩点击与右上角关闭按钮均不得关闭弹窗
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const backdrop = document.querySelector('[data-slot="dialog-overlay"]');
    expect(backdrop).not.toBeNull();
    if (backdrop) {
      fireEvent.pointerDown(backdrop);
      fireEvent.click(backdrop);
    }
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();

    // 即使外部父组件强制关闭再重开，外层提升的 useMutation 仍保持锁定，不发出第 2 次请求
    // 注：Base UI 模态弹窗打开时会将背景 DOM 设为 aria-hidden，通过文本定位背后的测试控制按钮
    fireEvent.click(screen.getByText('强制关闭'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByText('重新打开'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /创建中/ })).toBeDisabled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 结束后释放锁
    createDeferred.resolve?.(
      jsonResponse({
        code: 0,
        msg: 'ok',
        data: {
          id: 99,
          username: 'lock_tester',
          nickname: 'Lock Tester',
          email: null,
          phone: null,
          dept_id: null,
          status: 1,
          is_super_admin: false,
          remark: '',
          last_login_at: null,
          last_login_ip: null,
          created_at: '2026-12-04T12:00:00+08:00',
          updated_at: '2026-12-04T12:00:00+08:00',
        },
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('W3 regression: covers edit, reset-password, disable, and kick error mapping (422/403/409/503) and pending double-submit locks', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);

    let editCalls = 0;
    let resetCalls = 0;
    let kickCalls = 0;
    const editDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    const resetDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    const kickDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';

      if (method === 'PUT' && url.endsWith('/api/v1/system/users/2')) {
        editCalls += 1;
        if (editCalls === 1) {
          return Promise.resolve(
            jsonResponse(
              { code: 42200, msg: 'Invalid nickname', data: null, errors: { nickname: ['昵称包含非法字符'] } },
              422
            )
          );
        }
        if (editCalls === 2) {
          return Promise.resolve(
            jsonResponse({ code: 40900, msg: 'Cannot disable the last enabled super admin', data: null }, 409)
          );
        }
        return new Promise<Response>((resolve) => {
          editDeferred.resolve = resolve;
        });
      }

      if (method === 'PUT' && url.endsWith('/api/v1/system/users/2/password')) {
        resetCalls += 1;
        if (resetCalls === 1) {
          return Promise.resolve(
            jsonResponse(
              {
                code: 42200,
                msg: 'Weak password',
                data: null,
                errors: { new_password: ['密码强度不足'] },
              },
              422
            )
          );
        }
        if (resetCalls === 2) {
          return Promise.resolve(
            jsonResponse({ code: 40300, msg: 'Only a super admin can modify a super admin account', data: null }, 403)
          );
        }
        return new Promise<Response>((resolve) => {
          resetDeferred.resolve = resolve;
        });
      }

      if (method === 'POST' && url.endsWith('/api/v1/system/users/2/kick')) {
        kickCalls += 1;
        if (kickCalls === 1) {
          return Promise.resolve(
            jsonResponse({ code: 50300, msg: 'Session store is temporarily unavailable', data: null }, 503)
          );
        }
        return new Promise<Response>((resolve) => {
          kickDeferred.resolve = resolve;
        });
      }

      return Promise.resolve(
        jsonResponse({
          code: 0,
          msg: 'ok',
          data: {
            items: [
              {
                id: 2,
                username: 'bob',
                nickname: 'Bob',
                email: 'bob@example.com',
                phone: null,
                dept_id: null,
                status: 1,
                is_super_admin: false,
                remark: '',
                last_login_at: null,
                last_login_ip: null,
                created_at: '2026-12-01T08:00:00+08:00',
                updated_at: '2026-12-01T08:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          },
        })
      );
    });

    render(
      <AppProviders
        initialSession={{
          token: 'super-tok',
          user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true },
        }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Bob')).toBeInTheDocument();

    // 1. 编辑弹窗：422 字段回填 -> 409 冲突提示 -> pending 防重与 ESC 阻断
    await openRowAction(user, 'bob', '编辑');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('昵称包含非法字符')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('Cannot disable the last enabled super admin')).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: '保存修改' });
    await user.click(saveBtn);
    await user.click(saveBtn);
    expect(editCalls).toBe(3);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    editDeferred.resolve?.(
      jsonResponse({
        code: 0,
        msg: 'ok',
        data: {
          id: 2,
          username: 'bob',
          nickname: 'Bob',
          email: 'bob@example.com',
          phone: null,
          dept_id: null,
          status: 1,
          is_super_admin: false,
          remark: '',
          last_login_at: null,
          last_login_ip: null,
          created_at: '2026-12-01T08:00:00+08:00',
          updated_at: '2026-12-04T12:00:00+08:00',
        },
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 2. 重置密码弹窗：422 字段回填 -> 403 越权提示 -> pending 双提交锁
    await openRowAction(user, 'bob', '重置密码');
    await user.type(screen.getByLabelText('新密码'), 'ResetPass#2026');
    await user.type(screen.getByLabelText('确认新密码'), 'ResetPass#2026');
    await user.click(screen.getByRole('button', { name: '确认重置' }));
    expect(await screen.findByText('密码强度不足')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '确认重置' }));
    expect(await screen.findByText('Only a super admin can modify a super admin account')).toBeInTheDocument();

    const resetBtn = screen.getByRole('button', { name: '确认重置' });
    await user.click(resetBtn);
    await user.click(resetBtn);
    expect(resetCalls).toBe(3);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    resetDeferred.resolve?.(jsonResponse({ code: 0, msg: 'Password reset', data: null }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 3. 强制下线确认弹窗（AlertDialog）：503 提示 -> pending 锁与 ESC 阻断 -> 成功后关闭
    await openRowAction(user, 'bob', '强制下线');
    expect(await screen.findByText('确认强制下线')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认下线' }));
    expect(await screen.findByText('Session store is temporarily unavailable')).toBeInTheDocument();

    const kickBtn = screen.getByRole('button', { name: '确认下线' });
    await user.click(kickBtn);
    await user.click(kickBtn);
    expect(kickCalls).toBe(2);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    kickDeferred.resolve?.(jsonResponse({ code: 0, msg: 'User sessions revoked', data: null }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // 4. 禁用确认弹窗（AlertDialog）：触发禁用并验证 pending 双点击防重
    await openRowAction(user, 'bob', '禁用');
    expect(await screen.findByText('确认禁用管理员')).toBeInTheDocument();
    const disableConfirmBtn = screen.getByRole('button', { name: '确认禁用' });
    await user.click(disableConfirmBtn);
    await user.click(disableConfirmBtn);
    expect(editCalls).toBe(4);
    editDeferred.resolve?.(
      jsonResponse({
        code: 0,
        msg: 'ok',
        data: {
          id: 2,
          username: 'bob',
          nickname: 'Bob',
          email: 'bob@example.com',
          phone: null,
          dept_id: null,
          status: 0,
          is_super_admin: false,
          remark: '',
          last_login_at: null,
          last_login_ip: null,
          created_at: '2026-12-01T08:00:00+08:00',
          updated_at: '2026-12-04T12:00:00+08:00',
        },
      })
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('supports Base UI Select status filter and Pagination page navigation', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/v1/system/users')) {
        requestedUrls.push(url);
      }
      return Promise.resolve(
        jsonResponse({
          code: 0,
          msg: 'ok',
          data: {
            items: [
              {
                id: 3,
                username: 'carol',
                nickname: 'Carol',
                email: null,
                phone: null,
                dept_id: null,
                status: 0,
                is_super_admin: false,
                remark: '',
                last_login_at: null,
                last_login_ip: null,
                created_at: '2026-12-01T08:00:00+08:00',
                updated_at: '2026-12-01T08:00:00+08:00',
              },
            ],
            total: 45,
            page: url.includes('page=2') ? 2 : 1,
            page_size: 20,
          },
        })
      );
    });

    render(
      <AppProviders
        initialSession={{
          token: 'super-tok',
          user: { id: '1', username: 'admin', permissions: [], isSuperAdmin: true },
        }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Carol')).toBeInTheDocument();
    expect(screen.getByText('共 45 条，第 1 / 3 页')).toBeInTheDocument();

    // 筛选文本框一键清除仅修改草稿，不自动发起查询请求
    const usernameInput = screen.getByLabelText('按用户名筛选');
    fireEvent.change(usernameInput, { target: { value: 'temp_draft' } });
    expect(usernameInput).toHaveValue('temp_draft');
    const requestCountBeforeClear = requestedUrls.length;
    fireEvent.click(screen.getByRole('button', { name: '清除用户名筛选' }));
    expect(usernameInput).toHaveValue('');
    expect(requestedUrls).toHaveLength(requestCountBeforeClear);

    // 切换 Base UI Select 状态筛选为「禁用」并点击搜索，确认透传 status=0
    await user.click(screen.getByRole('combobox', { name: '按状态筛选' }));
    await user.click(await screen.findByRole('option', { name: '禁用' }));
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('status=0'))).toBe(true);
    });

    // 通过标准 Pagination 切换到第 2 页
    await user.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('page=2'))).toBe(true);
    });

    // 切换 page_size=50：重置 page=1 并立即按新条数重新查询
    await user.click(screen.getByRole('combobox', { name: '每页条数' }));
    await user.click(await screen.findByRole('option', { name: '50' }));
    await waitFor(() => {
      const last = new URLSearchParams((requestedUrls.at(-1) ?? '').split('?')[1] ?? '');
      expect(last.get('page')).toBe('1');
      expect(last.get('page_size')).toBe('50');
      expect(last.get('status')).toBe('0');
    });

    // 点击查询保留当前 page_size=50
    await user.click(screen.getByRole('button', { name: /查询/ }));
    await waitFor(() => {
      const last = new URLSearchParams((requestedUrls.at(-1) ?? '').split('?')[1] ?? '');
      expect(last.get('page')).toBe('1');
      expect(last.get('page_size')).toBe('50');
    });

    // 重置恢复默认 page=1 与 page_size=20 并清空筛选
    await user.click(screen.getByRole('button', { name: '重置' }));
    await waitFor(() => {
      const last = new URLSearchParams((requestedUrls.at(-1) ?? '').split('?')[1] ?? '');
      expect(last.get('page')).toBe('1');
      expect(last.get('page_size')).toBe('20');
      expect(last.get('status')).toBeNull();
    });
  });

  it('filters row DropdownMenu items by partial permissions and submits Base UI Select status change in UserFormDialog', async () => {
    const user = userEvent.setup();
    const registry = createModuleRegistry(appModules);
    const updatePayloads: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';

      if (method === 'PUT' && url.endsWith('/api/v1/system/users/2')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        updatePayloads.push(parsed);
        return Promise.resolve(
          jsonResponse({
            code: 0,
            msg: 'ok',
            data: {
              id: 2,
              username: 'bob',
              nickname: parsed.nickname,
              email: parsed.email,
              phone: parsed.phone,
              dept_id: null,
              status: parsed.status,
              is_super_admin: false,
              remark: parsed.remark,
              last_login_at: null,
              last_login_ip: null,
              created_at: '2026-12-01T08:00:00+08:00',
              updated_at: '2026-12-05T10:00:00+08:00',
            },
          })
        );
      }

      return Promise.resolve(
        jsonResponse({
          code: 0,
          msg: 'ok',
          data: {
            items: [
              {
                id: 2,
                username: 'bob',
                nickname: 'Bob',
                email: null,
                phone: null,
                dept_id: null,
                status: 1,
                is_super_admin: false,
                remark: '',
                last_login_at: null,
                last_login_ip: null,
                created_at: '2026-12-01T08:00:00+08:00',
                updated_at: '2026-12-01T08:00:00+08:00',
              },
            ],
            total: 1,
            page: 1,
            page_size: 20,
          },
        })
      );
    });

    render(
      <AppProviders
        initialSession={{
          token: 'partial-tok',
          user: {
            id: '5',
            username: 'editor',
            permissions: ['system:user:list', 'system:user:update'],
            isSuperAdmin: false,
          },
        }}
      >
        <MemoryRouter initialEntries={['/system/users']}>
          <AppRoutes registry={registry} />
        </MemoryRouter>
      </AppProviders>
    );

    expect(await screen.findByText('Bob')).toBeInTheDocument();

    // 1. 仅具备 list + update 权限：无「新建管理员」按钮，行级菜单仅展示「编辑」「禁用」且隐藏其他未授权项
    expect(screen.queryByRole('button', { name: /新建管理员/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '操作 bob' }));
    expect(await screen.findByRole('menuitem', { name: '编辑' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '禁用' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '重置密码' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '强制下线' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '删除' })).not.toBeInTheDocument();

    // 2. 通过编辑弹窗内 Base UI Select 将账号状态从「启用」切换为「禁用」并提交 status: 0
    await user.click(screen.getByRole('menuitem', { name: '编辑' }));
    const statusTrigger = await screen.findByRole('combobox', { name: '账号状态' });
    expect(statusTrigger).toHaveTextContent('启用');

    await user.click(statusTrigger);
    await user.click(await screen.findByRole('option', { name: '禁用' }));
    expect(statusTrigger).toHaveTextContent('禁用');

    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(updatePayloads).toHaveLength(1));
    expect(updatePayloads[0]?.status).toBe(0);
    expect(await screen.findByText('管理员信息已更新')).toBeInTheDocument();
  });
});
