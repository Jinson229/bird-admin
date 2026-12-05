import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '@/common/auth/AuthProvider';
import { sanitizeRedirectPath } from '@/common/auth/RouteGuard';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useSubmitLock } from '@/common/hooks/useSubmitLock';
import { ApiError } from '@/common/http/errors';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { loginAdmin } from '../api/auth';
import { loginFormSchema, type LoginFormValues } from '../types';

/**
 * 独立管理员登录页（经 systemModule.publicRoutes 挂载于管理布局之外）。
 * 支持本地 Schema 校验、后端 422 字段回填、401/429/503 反馈、防重提交及安全相对路径回跳。
 */
export function LoginPage() {
  const { isAuthenticated, setSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = sanitizeRedirectPath(searchParams.get('redirect'));

  const submitLock = useSubmitLock();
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

  if (isAuthenticated) {
    return <Navigate to={redirectTarget} replace />;
  }

  const onSubmit = handleSubmit(async (values) => {
    await submitLock.run(async () => {
      setFormError(null);
      try {
        const result = await loginAdmin(values.username, values.password);
        setSession(result.accessToken, result.user);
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
  });

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-xl">bird-admin 管理后台登录</CardTitle>
          <CardDescription>请使用管理员账号和密码登录系统。</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
            {formError ? <Alert variant="destructive">{formError}</Alert> : null}

            <div className="space-y-1.5">
              <Label htmlFor="login-username">用户名</Label>
              <Input
                id="login-username"
                autoComplete="username"
                placeholder="请输入用户名"
                disabled={submitLock.isSubmitting}
                {...register('username')}
              />
              {errors.username ? (
                <p role="alert" className="text-xs text-destructive">
                  {errors.username.message}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="login-password">密码</Label>
              <Input
                id="login-password"
                type="password"
                autoComplete="current-password"
                placeholder="请输入密码"
                disabled={submitLock.isSubmitting}
                {...register('password')}
              />
              {errors.password ? (
                <p role="alert" className="text-xs text-destructive">
                  {errors.password.message}
                </p>
              ) : null}
            </div>

            <Button type="submit" className="w-full" disabled={submitLock.isSubmitting}>
              {submitLock.isSubmitting ? '登录中...' : '登录'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
