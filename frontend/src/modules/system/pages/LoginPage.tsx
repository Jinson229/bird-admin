import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '@/common/auth/AuthProvider';
import { sanitizeRedirectPath } from '@/common/auth/RouteGuard';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { ApiError } from '@/common/http/errors';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ClearableInput } from '@/common/components/ClearableInput';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { loginAdmin } from '../api/auth';
import { loginFormSchema, type LoginFormValues } from '../types';

const LOGIN_MUTATION_KEY = ['system', 'auth', 'login'] as const;

/**
 * 独立管理员登录页（经 systemModule.publicRoutes 挂载于管理布局之外）。
 * 基于 shadcn Field、react-hook-form + Zod 与 TanStack Query useMutation 实现表单校验、
 * 后端 422 字段回填、401/429/503 反馈、防重提交及安全相对路径回跳。
 */
export function LoginPage() {
  const { isAuthenticated, setSession } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = sanitizeRedirectPath(searchParams.get('redirect'));

  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginFormSchema),
    defaultValues: { username: '', password: '' },
  });

  const loginMutation = useMutation({
    mutationKey: LOGIN_MUTATION_KEY,
    mutationFn: (values: LoginFormValues) => loginAdmin(values.username, values.password),
  });

  if (isAuthenticated) {
    return <Navigate to={redirectTarget} replace />;
  }

  const isPending = loginMutation.isPending;

  const onSubmit = handleSubmit(async (values) => {
    if (isPending || queryClient.isMutating({ mutationKey: LOGIN_MUTATION_KEY }) > 0) {
      return;
    }
    setFormError(null);
    try {
      const result = await loginMutation.mutateAsync(values);
      setSession(result.accessToken, result.user);
      notify.dismiss('auth-logout');
      notify.dismiss('auth-session-expired');
      void navigate(redirectTarget, { replace: true });
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setFormError('登录失败次数过多，账号与当前 IP 已临时锁定，请稍后再试。');
          return;
        }
        if (err.status === 503) {
          setFormError('认证服务暂时不可用，请稍后重试。');
          return;
        }
        setFormError(err.message || '用户名或密码错误');
        return;
      }
      setFormError('网络异常，请检查连接后重试。');
    }
  });

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-xl">bird-admin 管理后台登录</CardTitle>
          <CardDescription>请使用管理员账号和密码登录系统。</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void onSubmit(e)} noValidate>
            <FieldGroup>
              {formError ? (
                <Alert variant="destructive">
                  <AlertCircle aria-hidden="true" />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              ) : null}

              <Field data-invalid={Boolean(errors.username) || undefined}>
                <FieldLabel htmlFor="login-username">用户名</FieldLabel>
                <ClearableInput
                  id="login-username"
                  autoComplete="username"
                  placeholder="请输入用户名"
                  clearLabel="清除用户名"
                  aria-invalid={Boolean(errors.username)}
                  disabled={isPending}
                  {...register('username')}
                />
                <FieldError errors={[errors.username]} />
              </Field>

              <Field data-invalid={Boolean(errors.password) || undefined}>
                <FieldLabel htmlFor="login-password">密码</FieldLabel>
                <ClearableInput
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="请输入密码"
                  clearLabel="清除密码"
                  aria-invalid={Boolean(errors.password)}
                  disabled={isPending}
                  {...register('password')}
                />
                <FieldError errors={[errors.password]} />
              </Field>

              <Button type="submit" className="w-full" disabled={isPending}>
                {isPending ? (
                  <>
                    <Spinner aria-hidden="true" />
                    登录中...
                  </>
                ) : (
                  '登录'
                )}
              </Button>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
