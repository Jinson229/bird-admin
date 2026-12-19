import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '@/common/auth/AuthProvider';
import { sanitizeRedirectPath } from '@/common/auth/RouteGuard';
import { ClearableInput } from '@/common/components/ClearableInput';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useRevalidateErrorsOnLocaleChange } from '@/common/forms/useRevalidateErrorsOnLocaleChange';
import { ApiError } from '@/common/http/errors';
import { LanguageSwitcher } from '@/common/i18n/LanguageSwitcher';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { loginAdmin } from '../api/auth';
import { createLoginFormSchema, type LoginFormValues } from '../types';

const LOGIN_MUTATION_KEY = ['system', 'auth', 'login'] as const;

/**
 * 独立管理员登录页（经 systemModule.publicRoutes 挂载于管理布局之外）。
 * 基于 shadcn Field、react-hook-form + Zod 与 TanStack Query useMutation 实现表单校验、
 * 后端 422 字段回填、401/429/503 反馈、防重提交、右上角语言切换及安全相对路径回跳。
 */
export function LoginPage() {
  const { t } = useTranslation('system');
  const { isAuthenticated, setSession } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = sanitizeRedirectPath(searchParams.get('redirect'));

  const [formError, setFormError] = useState<string | null>(null);

  const schema = useMemo(() => createLoginFormSchema((key) => t(key)), [t]);

  const {
    register,
    handleSubmit,
    setError,
    trigger,
    formState: { errors },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { username: '', password: '' },
  });

  const loginMutation = useMutation({
    mutationKey: LOGIN_MUTATION_KEY,
    mutationFn: (values: LoginFormValues) => loginAdmin(values.username, values.password),
  });

  const isPending = loginMutation.isPending;

  useRevalidateErrorsOnLocaleChange({
    errors,
    trigger,
    disabled: isPending,
  });

  if (isAuthenticated) {
    return <Navigate to={redirectTarget} replace />;
  }

  const onSubmit = handleSubmit(async (values) => {
    if (isPending || queryClient.isMutating({ mutationKey: LOGIN_MUTATION_KEY }) > 0) {
      return;
    }
    setFormError(null);
    try {
      const result = await loginMutation.mutateAsync(values);
      setSession(result.accessToken, result.user, result.menusLocale);
      notify.dismiss('auth-logout');
      notify.dismiss('auth-session-expired');
      void navigate(redirectTarget, { replace: true });
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setFormError(t('login.tooManyAttempts'));
          return;
        }
        if (err.status === 503) {
          setFormError(t('login.serviceUnavailable'));
          return;
        }
        setFormError(err.message || t('login.invalidCredentials'));
        return;
      }
      setFormError(t('login.networkError'));
    }
  });

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background px-4">
      <div className="absolute top-4 right-4">
        <LanguageSwitcher />
      </div>

      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-xl">{t('login.title')}</CardTitle>
          <CardDescription>{t('login.description')}</CardDescription>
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
                <FieldLabel htmlFor="login-username">{t('login.usernameLabel')}</FieldLabel>
                <ClearableInput
                  id="login-username"
                  autoComplete="username"
                  placeholder={t('login.usernamePlaceholder')}
                  clearLabel={t('login.clearUsername')}
                  aria-invalid={Boolean(errors.username)}
                  disabled={isPending}
                  {...register('username')}
                />
                <FieldError errors={[errors.username]} />
              </Field>

              <Field data-invalid={Boolean(errors.password) || undefined}>
                <FieldLabel htmlFor="login-password">{t('login.passwordLabel')}</FieldLabel>
                <ClearableInput
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder={t('login.passwordPlaceholder')}
                  clearLabel={t('login.clearPassword')}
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
                    {t('login.submitting')}
                  </>
                ) : (
                  t('login.submit')
                )}
              </Button>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
