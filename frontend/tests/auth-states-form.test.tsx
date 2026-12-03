import { zodResolver } from '@hookform/resolvers/zod';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AuthProvider } from '@/common/auth/AuthProvider';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { RouteGuard } from '@/common/auth/RouteGuard';
import { EmptyView, ErrorView, ForbiddenView, LoadingView } from '@/common/components/StateViews';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { ApiValidationError } from '@/common/http/errors';

describe('PermissionGuard, RouteGuard, and StateViews', () => {
  it('hides unauthorized buttons and renders 403 ForbiddenView on unauthorized routes', () => {
    render(
      <AuthProvider
        initialToken="tok"
        initialUser={{ id: '1', username: 'alice', permissions: ['system:user:list'] }}
      >
        <PermissionGuard code="system:user:list">
          <button type="button">View Users</button>
        </PermissionGuard>
        <PermissionGuard code="system:user:delete">
          <button type="button">Delete User</button>
        </PermissionGuard>
        <RouteGuard permission="system:role:list">
          <div>Role Page</div>
        </RouteGuard>
      </AuthProvider>
    );

    expect(screen.getByRole('button', { name: 'View Users' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete User' })).not.toBeInTheDocument();
    expect(screen.queryByText('Role Page')).not.toBeInTheDocument();
    expect(screen.getByText('403 无访问权限')).toBeInTheDocument();
    expect(screen.getByText(/system:role:list/)).toBeInTheDocument();
  });

  it('renders loading, empty, error with retry, and forbidden views consistently', async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();

    render(
      <div>
        <LoadingView label="加载中测试" />
        <EmptyView />
        <ErrorView message="服务繁忙" requestId="req-err-1" onRetry={onRetry} />
        <ForbiddenView permission="order:export:run" />
      </div>
    );

    expect(screen.getByText('加载中测试')).toBeInTheDocument();
    expect(screen.getByText('暂无数据')).toBeInTheDocument();
    expect(screen.getByText('Request ID: req-err-1')).toBeInTheDocument();
    expect(screen.getByText(/order:export:run/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('Zod form validation and HTTP 422 server error mapping', () => {
  const schema = z.object({
    username: z.string().min(3, '用户名至少 3 个字符'),
  });

  type FormValues = z.infer<typeof schema>;

  function DemoForm({ onSubmit }: { onSubmit: (values: FormValues) => Promise<void> }) {
    const {
      register,
      handleSubmit,
      setError,
      formState: { errors },
    } = useForm<FormValues>({
      resolver: zodResolver(schema),
      defaultValues: { username: '' },
    });

    const submit = handleSubmit(async (values) => {
      try {
        await onSubmit(values);
      } catch (err: unknown) {
        applyApiValidationErrors(err, setError);
      }
    });

    return (
      <form onSubmit={(e) => void submit(e)}>
        <input aria-label="username" {...register('username')} />
        {errors.username ? <span role="alert">{errors.username.message}</span> : null}
        <button type="submit">Save</button>
      </form>
    );
  }

  it('validates locally with Zod and maps backend 422 field errors onto inputs', async () => {
    const user = userEvent.setup();
    const submitHandler = vi.fn(async () => {
      throw new ApiValidationError('Validation failed', {
        username: ['用户名已存在'],
      });
    });

    render(<DemoForm onSubmit={submitHandler} />);

    await user.type(screen.getByLabelText('username'), 'ab');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('用户名至少 3 个字符')).toBeInTheDocument();
    expect(submitHandler).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('username'), 'cd');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('用户名已存在')).toBeInTheDocument();
    expect(submitHandler).toHaveBeenCalledTimes(1);
  });
});
