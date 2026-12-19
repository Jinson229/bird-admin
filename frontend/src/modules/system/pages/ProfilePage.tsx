import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  KeyRound,
  LogOut,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UserRound,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useAuth, type BackendAuthDataScope } from '@/common/auth/AuthProvider';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableTextarea } from '@/common/components/ClearableTextarea';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useRevalidateErrorsOnLocaleChange } from '@/common/forms/useRevalidateErrorsOnLocaleChange';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
import { useRestoreTabScroll, useSubmitLock } from '@/common/navigation/TabsProvider';
import { formatDateTime } from '@/common/utils/dateTime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import {
  changeCurrentPassword,
  fetchCurrentProfile,
  fetchCurrentSessions,
  revokeCurrentSession,
  revokeOtherCurrentSessions,
  updateCurrentProfile,
} from '../api/auth';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import {
  createChangePasswordSchema,
  createProfileFormSchema,
  emptyStringToNull,
  type ChangePasswordFormValues,
  type OnlineSessionRecord,
  type ProfileFormValues,
  type ProfileRecord,
  type UpdateProfilePayload,
} from '../types';

const PROFILE_QUERY_KEY = ['system', 'auth', 'profile'] as const;
const SESSIONS_QUERY_KEY = ['system', 'auth', 'sessions'] as const;
const UPDATE_PROFILE_MUTATION_KEY = ['system', 'auth', 'update-profile'] as const;
const CHANGE_PASSWORD_MUTATION_KEY = ['system', 'auth', 'change-password'] as const;
const REVOKE_SESSION_MUTATION_KEY = ['system', 'auth', 'revoke-session'] as const;
const REVOKE_OTHERS_MUTATION_KEY = ['system', 'auth', 'revoke-other-sessions'] as const;

type SessionConfirmState =
  | { kind: 'single'; session: OnlineSessionRecord }
  | { kind: 'others'; count: number }
  | null;

function getAvatarInitials(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') {
    return 'A';
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function describeDataScope(
  scope: BackendAuthDataScope | undefined,
  isSuperAdmin: boolean,
  t: (key: string, opts?: Record<string, unknown>) => string
): string {
  if (isSuperAdmin || scope?.all) {
    return t('profile.overview.dataScopeAll');
  }
  const deptCount = scope?.dept_ids?.length ?? 0;
  if (deptCount > 0) {
    return scope?.self_only
      ? t('profile.overview.dataScopeDeptsAndSelf', { count: deptCount })
      : t('profile.overview.dataScopeDepts', { count: deptCount });
  }
  return t('profile.overview.dataScopeSelf');
}

function isMobileUserAgent(userAgent: string): boolean {
  return /iphone|ipad|android|mobile/i.test(userAgent);
}

/** 将原始 User-Agent 提取为简洁可读的浏览器/平台摘要，完整原文保留在 title 提示中。 */
function summarizeUserAgent(userAgent: string, unknownLabel: string): string {
  const trimmed = userAgent.trim();
  if (trimmed === '') {
    return unknownLabel;
  }

  let browser: string;
  if (/edg\//i.test(trimmed) || /edge\//i.test(trimmed)) {
    browser = 'Edge';
  } else if (/chrome\//i.test(trimmed) && !/chromium/i.test(trimmed)) {
    browser = 'Chrome';
  } else if (/firefox\//i.test(trimmed)) {
    browser = 'Firefox';
  } else if (/safari\//i.test(trimmed) && !/chrome\//i.test(trimmed)) {
    browser = 'Safari';
  } else {
    return trimmed.length > 48 ? `${trimmed.slice(0, 48)}...` : trimmed;
  }

  let platform = '';
  if (/iphone|ipad/i.test(trimmed)) {
    platform = 'iOS';
  } else if (/android/i.test(trimmed)) {
    platform = 'Android';
  } else if (/mac os|macintosh|mac/i.test(trimmed)) {
    platform = 'macOS';
  } else if (/windows/i.test(trimmed)) {
    platform = 'Windows';
  } else if (/linux/i.test(trimmed)) {
    platform = 'Linux';
  }

  return platform !== '' ? `${browser} · ${platform}` : browser;
}

function toProfileFormValues(profile: ProfileRecord): ProfileFormValues {
  return {
    nickname: profile.nickname,
    email: profile.email ?? '',
    phone: profile.phone ?? '',
    remark: profile.remark,
  };
}

/** 返回稳定函数以在异步写回调中校验组件仍处于挂载态，避免旧页面回调触发状态更新或副作用。 */
function useIsMounted(): () => boolean {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return useCallback(() => mountedRef.current, []);
}

interface ProfileBasicInfoCardProps {
  profile: ProfileRecord;
}

/** 右侧卡片 1：基础资料自助编辑（仅允许修改 nickname/email/phone/remark，保存后同步刷新侧边栏）。 */
function ProfileBasicInfoCard({ profile }: ProfileBasicInfoCardProps) {
  const { t } = useTranslation(['system', 'common']);
  const { refreshUser, getSessionEpoch } = useAuth();
  const isMounted = useIsMounted();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);
  const lastSyncedSignatureRef = useRef<string>('');
  const schema = useMemo(() => createProfileFormSchema((key) => t(`system:${key}`)), [t]);

  const {
    control,
    handleSubmit,
    setError,
    reset,
    trigger,
    formState: { errors, isDirty },
  } = useForm<ProfileFormValues>({
    resolver: zodResolver(schema),
    defaultValues: toProfileFormValues(profile),
  });

  const remarkValue = useWatch({ control, name: 'remark' });
  const remarkLength = (remarkValue ?? '').length;

  useEffect(() => {
    const signature = `${String(profile.id)}|${profile.updated_at ?? ''}|${profile.nickname}|${profile.email ?? ''}|${profile.phone ?? ''}|${profile.remark}`;
    if (lastSyncedSignatureRef.current === signature) {
      return;
    }
    // 仅在首次加载或表单未修改时跟随服务端快照同步，防止编辑中后台重拉覆盖用户输入
    if (lastSyncedSignatureRef.current === '' || !isDirty) {
      lastSyncedSignatureRef.current = signature;
      reset(toProfileFormValues(profile));
    }
  }, [profile, isDirty, reset]);

  const updateMutation = useMutation({
    mutationKey: UPDATE_PROFILE_MUTATION_KEY,
    mutationFn: (payload: UpdateProfilePayload) => updateCurrentProfile(payload),
  });

  const isPending = updateMutation.isPending;
  useSubmitLock(isPending, 'profile-update');
  useRevalidateErrorsOnLocaleChange({
    errors,
    trigger,
    disabled: isPending,
  });

  const onSubmit = handleSubmit(async (values) => {
    if (isPending || queryClient.isMutating({ mutationKey: UPDATE_PROFILE_MUTATION_KEY }) > 0) {
      return;
    }
    const startEpoch = getSessionEpoch();
    const isStale = () => !isMounted() || getSessionEpoch() !== startEpoch;
    setFormError(null);

    const payload: UpdateProfilePayload = {
      nickname: values.nickname.trim(),
      email: emptyStringToNull(values.email),
      phone: emptyStringToNull(values.phone),
      remark: values.remark.trim(),
    };

    try {
      const updated = await updateMutation.mutateAsync(payload);
      // 退出登录、切换账号或页面卸载后严禁写回新会话缓存、弹出旧提示或刷新新会话
      if (isStale()) {
        return;
      }
      queryClient.setQueryData(PROFILE_QUERY_KEY, updated);
      reset(toProfileFormValues(updated));
      notify.success(t('system:profile.basic.saved'), { id: 'profile-update' });

      try {
        await refreshUser();
      } catch {
        if (isStale()) {
          return;
        }
        notify.warning(t('system:profile.basic.refreshSyncWarn'), {
          id: 'profile-refresh-user',
        });
      }
    } catch (err: unknown) {
      if (isStale()) {
        return;
      }
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        setFormError(err.message || t('system:profile.basic.saveFailed'));
        return;
      }
      setFormError(t('system:profile.basic.networkError'));
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <UserRound className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>{t('system:profile.basic.title')}</span>
        </CardTitle>
        <CardDescription>{t('system:profile.basic.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
          <FieldGroup>
            {formError ? (
              <Alert variant="destructive">
                <AlertCircle aria-hidden="true" />
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field data-invalid={Boolean(errors.nickname) || undefined}>
                <FieldLabel htmlFor="profile-nickname">
                  {t('system:profile.basic.nicknameLabel')}
                </FieldLabel>
                <Controller
                  control={control}
                  name="nickname"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-nickname"
                      type="text"
                      autoComplete="nickname"
                      placeholder={t('system:profile.basic.nicknamePlaceholder')}
                      clearLabel={t('system:profile.basic.clearNickname')}
                      aria-invalid={Boolean(errors.nickname)}
                      disabled={isPending}
                    />
                  )}
                />
                <FieldError errors={[errors.nickname]} />
              </Field>

              <Field data-invalid={Boolean(errors.phone) || undefined}>
                <FieldLabel htmlFor="profile-phone">
                  {t('system:profile.basic.phoneLabel')}
                </FieldLabel>
                <Controller
                  control={control}
                  name="phone"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-phone"
                      type="tel"
                      autoComplete="tel"
                      placeholder={t('system:profile.basic.phonePlaceholder')}
                      clearLabel={t('system:profile.basic.clearPhone')}
                      aria-invalid={Boolean(errors.phone)}
                      disabled={isPending}
                    />
                  )}
                />
                <FieldError errors={[errors.phone]} />
              </Field>
            </div>

            <Field data-invalid={Boolean(errors.email) || undefined}>
              <FieldLabel htmlFor="profile-email">
                {t('system:profile.basic.emailLabel')}
              </FieldLabel>
              <Controller
                control={control}
                name="email"
                render={({ field }) => (
                  <ClearableInput
                    {...field}
                    id="profile-email"
                    type="email"
                    autoComplete="email"
                    placeholder={t('system:profile.basic.emailPlaceholder')}
                    clearLabel={t('system:profile.basic.clearEmail')}
                    aria-invalid={Boolean(errors.email)}
                    disabled={isPending}
                  />
                )}
              />
              <FieldError errors={[errors.email]} />
            </Field>

            <Field data-invalid={Boolean(errors.remark) || undefined}>
              <FieldLabel htmlFor="profile-remark">
                {t('system:profile.basic.remarkLabel')}
              </FieldLabel>
              <Controller
                control={control}
                name="remark"
                render={({ field }) => (
                  <ClearableTextarea
                    {...field}
                    id="profile-remark"
                    rows={3}
                    placeholder={t('system:profile.basic.remarkPlaceholder')}
                    clearLabel={t('system:profile.basic.clearRemark')}
                    aria-invalid={Boolean(errors.remark)}
                    disabled={isPending}
                  />
                )}
              />
              <FieldDescription className="flex justify-end text-xs">
                {remarkLength} / 255
              </FieldDescription>
              <FieldError errors={[errors.remark]} />
            </Field>
          </FieldGroup>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={isPending || !isDirty}
              onClick={() => {
                setFormError(null);
                reset(toProfileFormValues(profile));
              }}
            >
              {t('common:actions.reset')}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <>
                  <Spinner aria-hidden="true" />
                  {t('system:profile.basic.submitting')}
                </>
              ) : (
                t('system:profile.basic.submit')
              )}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** 右侧卡片 2：修改登录密码（承接 PUT /api/v1/auth/password，成功后全端失效并跳转 /login）。 */
function ProfilePasswordCard() {
  const { t } = useTranslation(['system', 'common']);
  const { clearSession, getSessionEpoch } = useAuth();
  const isMounted = useIsMounted();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);
  const schema = useMemo(() => createChangePasswordSchema((key) => t(`system:${key}`)), [t]);

  const {
    control,
    handleSubmit,
    setError,
    reset,
    trigger,
    formState: { errors },
  } = useForm<ChangePasswordFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      current_password: '',
      new_password: '',
      new_password_confirmation: '',
    },
  });

  const changePasswordMutation = useMutation({
    mutationKey: CHANGE_PASSWORD_MUTATION_KEY,
    mutationFn: (values: ChangePasswordFormValues) => changeCurrentPassword(values),
  });

  const isPending = changePasswordMutation.isPending;
  useSubmitLock(isPending, 'profile-change-password');
  useRevalidateErrorsOnLocaleChange({
    errors,
    trigger,
    disabled: isPending,
  });

  const onSubmit = handleSubmit(async (values) => {
    if (isPending || queryClient.isMutating({ mutationKey: CHANGE_PASSWORD_MUTATION_KEY }) > 0) {
      return;
    }
    const startEpoch = getSessionEpoch();
    const isStale = () => !isMounted() || getSessionEpoch() !== startEpoch;
    setFormError(null);
    try {
      await changePasswordMutation.mutateAsync(values);
      // 严禁旧账号的迟到改密响应清空后续新登录账号的会话或将其踢回 /login
      if (isStale()) {
        return;
      }
      reset();
      setFormError(null);
      notify.success(t('system:profile.password.changed'));
      clearSession();
      void navigate('/login', { replace: true });
    } catch (err: unknown) {
      if (isStale()) {
        return;
      }
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        if (err.status === 503) {
          setFormError(t('system:profile.password.serviceUnavailable'));
          return;
        }
        setFormError(err.message || t('system:profile.password.failed'));
        return;
      }
      setFormError(t('system:profile.password.networkError'));
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>{t('system:profile.password.title')}</span>
        </CardTitle>
        <CardDescription>{t('system:profile.password.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
          <FieldGroup>
            {formError ? (
              <Alert variant="destructive">
                <AlertCircle aria-hidden="true" />
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <Field data-invalid={Boolean(errors.current_password) || undefined}>
              <FieldLabel htmlFor="profile-pwd-current">
                {t('system:profile.password.currentLabel')}
              </FieldLabel>
              <Controller
                control={control}
                name="current_password"
                render={({ field }) => (
                  <ClearableInput
                    {...field}
                    id="profile-pwd-current"
                    type="password"
                    autoComplete="current-password"
                    placeholder={t('system:profile.password.currentPlaceholder')}
                    clearLabel={t('system:profile.password.clearCurrent')}
                    aria-invalid={Boolean(errors.current_password)}
                    disabled={isPending}
                  />
                )}
              />
              <FieldError errors={[errors.current_password]} />
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field data-invalid={Boolean(errors.new_password) || undefined}>
                <FieldLabel htmlFor="profile-pwd-new">
                  {t('system:profile.password.newLabel')}
                </FieldLabel>
                <Controller
                  control={control}
                  name="new_password"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-pwd-new"
                      type="password"
                      autoComplete="new-password"
                      placeholder={t('system:profile.password.newPlaceholder')}
                      clearLabel={t('system:profile.password.clearNew')}
                      aria-invalid={Boolean(errors.new_password)}
                      disabled={isPending}
                    />
                  )}
                />
                <FieldError errors={[errors.new_password]} />
              </Field>

              <Field data-invalid={Boolean(errors.new_password_confirmation) || undefined}>
                <FieldLabel htmlFor="profile-pwd-confirm">
                  {t('system:profile.password.confirmLabel')}
                </FieldLabel>
                <Controller
                  control={control}
                  name="new_password_confirmation"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-pwd-confirm"
                      type="password"
                      autoComplete="new-password"
                      placeholder={t('system:profile.password.confirmPlaceholder')}
                      clearLabel={t('system:profile.password.clearConfirm')}
                      aria-invalid={Boolean(errors.new_password_confirmation)}
                      disabled={isPending}
                    />
                  )}
                />
                <FieldError errors={[errors.new_password_confirmation]} />
              </Field>
            </div>
          </FieldGroup>

          <div className="flex items-center justify-end pt-2">
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <>
                  <Spinner aria-hidden="true" />
                  {t('system:profile.password.submitting')}
                </>
              ) : (
                t('system:profile.password.submit')
              )}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** 右侧卡片 3：多端在线会话查看、安全刷新与单/批量二次确认下线。 */
function ProfileSessionsCard() {
  const { t } = useTranslation(['system', 'common']);
  const { getSessionEpoch } = useAuth();
  const isMounted = useIsMounted();
  const queryClient = useQueryClient();
  const [confirmState, setConfirmState] = useState<SessionConfirmState>(null);

  const sessionsQuery = useQuery({
    queryKey: SESSIONS_QUERY_KEY,
    queryFn: ({ signal }) => fetchCurrentSessions(signal),
  });

  const handleManualRefresh = useManualRefetch(sessionsQuery.refetch, {
    queryKey: SESSIONS_QUERY_KEY,
    id: 'refresh-profile-sessions',
    successMessage: t('common:actions.refresh'),
    errorMessage: t('system:profile.sessions.loadErrorTitle'),
  });

  const items = sessionsQuery.data?.items ?? [];
  const otherSessionsCount = items.filter((item) => !item.is_current).length;
  const errorObj = sessionsQuery.error;
  const unknownDevice = t('system:profile.sessions.unknownDevice');

  const invalidateSessions = () => {
    void queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
  };

  return (
    <>
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="size-4 text-muted-foreground" aria-hidden="true" />
              <span>{t('system:profile.sessions.title')}</span>
            </CardTitle>
            <CardDescription>{t('system:profile.sessions.description')}</CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={sessionsQuery.isFetching}
              onClick={() => void handleManualRefresh()}
            >
              <RefreshCw
                className={sessionsQuery.isFetching ? 'size-4 animate-spin' : 'size-4'}
                aria-hidden="true"
              />
              <span>{t('common:actions.refresh')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={sessionsQuery.isPending || otherSessionsCount === 0}
              onClick={() => setConfirmState({ kind: 'others', count: otherSessionsCount })}
            >
              <LogOut className="size-4" aria-hidden="true" />
              <span>{t('system:profile.sessions.revokeOthers')}</span>
            </Button>
          </div>
        </CardHeader>

        <CardContent>
          {sessionsQuery.isPending ? (
            <LoadingView label={t('system:profile.sessions.loading')} />
          ) : sessionsQuery.isError ? (
            <ErrorView
              title={t('system:profile.sessions.loadErrorTitle')}
              message={
                errorObj instanceof ApiError ? errorObj.message : t('system:login.networkError')
              }
              requestId={errorObj instanceof ApiError ? errorObj.requestId : null}
              onRetry={() => void sessionsQuery.refetch()}
            />
          ) : items.length === 0 ? (
            <EmptyView
              title={t('system:profile.sessions.emptyTitle')}
              description={t('system:profile.sessions.emptyDescription')}
            />
          ) : (
            <ul
              className="divide-y rounded-lg border"
              aria-label={t('system:profile.sessions.listAria')}
            >
              {items.map((session) => {
                const mobile = isMobileUserAgent(session.user_agent);
                const summary = summarizeUserAgent(session.user_agent, unknownDevice);
                return (
                  <li
                    key={session.session_id}
                    className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                        {mobile ? (
                          <Smartphone className="size-4" aria-hidden="true" />
                        ) : (
                          <Monitor className="size-4" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="truncate text-sm font-medium text-foreground"
                            title={session.user_agent || undefined}
                          >
                            {summary}
                          </span>
                          {session.is_current ? (
                            <Badge variant="secondary">
                              {t('system:profile.sessions.currentDeviceBadge')}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>
                            {t('system:profile.sessions.ipLabel')}: {session.ip || '—'}
                          </span>
                          <span>
                            {t('system:profile.sessions.issuedAtLabel')}:{' '}
                            {formatDateTime(session.issued_at)}
                          </span>
                          <span>
                            {t('system:profile.sessions.expiresAtLabel')}:{' '}
                            {formatDateTime(session.expires_at)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {!session.is_current ? (
                      <div className="shrink-0 sm:ml-4">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setConfirmState({ kind: 'single', session })}
                        >
                          {t('system:profile.sessions.revokeSingle')}
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <ConfirmActionDialog
        open={confirmState !== null}
        title={
          confirmState?.kind === 'others'
            ? t('system:profile.sessions.revokeOthersTitle')
            : t('system:profile.sessions.revokeSingleTitle')
        }
        description={
          confirmState?.kind === 'others'
            ? t('system:profile.sessions.revokeOthersDescription', { count: confirmState.count })
            : confirmState?.kind === 'single'
              ? t('system:profile.sessions.revokeSingleDescription', {
                  ip: confirmState.session.ip || '—',
                })
              : ''
        }
        confirmLabel={
          confirmState?.kind === 'others'
            ? t('system:profile.sessions.revokeOthersConfirm')
            : t('system:profile.sessions.revokeSingleConfirm')
        }
        destructive
        mutationKey={
          confirmState?.kind === 'others'
            ? REVOKE_OTHERS_MUTATION_KEY
            : REVOKE_SESSION_MUTATION_KEY
        }
        onOpenChange={(open) => {
          if (!open) {
            setConfirmState(null);
          }
        }}
        onConfirm={async () => {
          if (!confirmState) {
            return;
          }
          const startEpoch = getSessionEpoch();
          const isStale = () => !isMounted() || getSessionEpoch() !== startEpoch;

          if (confirmState.kind === 'others') {
            const res = await revokeOtherCurrentSessions();
            if (isStale()) {
              return;
            }
            notify.success(
              t('system:profile.sessions.revokedOthersSuccess', { count: res.revoked_count }),
              { id: 'profile-revoke-others' }
            );
          } else {
            await revokeCurrentSession(confirmState.session.session_id);
            if (isStale()) {
              return;
            }
            notify.success(t('system:profile.sessions.revokedSingleSuccess'), {
              id: 'profile-revoke-single',
            });
          }
          invalidateSessions();
        }}
      />
    </>
  );
}

/**
 * 个人中心独立页面（/profile，auth_only，无业务权限码）：
 * 左侧呈现只读账号概览，右侧直接纵向展示基础资料、修改密码与在线会话三张卡片（不做 Tab 切换）。
 */
export function ProfilePage() {
  const { t } = useTranslation(['system', 'common']);
  const profileQuery = useQuery({
    queryKey: PROFILE_QUERY_KEY,
    queryFn: ({ signal }) => fetchCurrentProfile(signal),
  });

  useRestoreTabScroll('/profile', !profileQuery.isPending);

  const profileError = profileQuery.error;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('system:routes.profile')}</h1>
      </div>

      {profileQuery.isPending ? (
        <LoadingView label={t('common:states.loading')} />
      ) : profileQuery.isError ? (
        <ErrorView
          title={t('system:profile.loadErrorTitle')}
          message={
            profileError instanceof ApiError
              ? profileError.message
              : t('system:login.networkError')
          }
          requestId={profileError instanceof ApiError ? profileError.requestId : null}
          onRetry={() => void profileQuery.refetch()}
        />
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* 左侧：只读账号概览卡片 */}
          <Card className="lg:col-span-4">
            <CardContent className="space-y-5">
              <div className="flex flex-col items-center text-center">
                <Avatar className="size-16 rounded-xl">
                  <AvatarFallback className="rounded-xl text-lg font-semibold">
                    {getAvatarInitials(profileQuery.data.nickname || profileQuery.data.username)}
                  </AvatarFallback>
                </Avatar>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <h2 className="text-lg font-semibold text-foreground">
                    {profileQuery.data.nickname || profileQuery.data.username}
                  </h2>
                  {profileQuery.data.is_super_admin ? (
                    <Badge variant="secondary">{t('system:profile.overview.superAdminBadge')}</Badge>
                  ) : null}
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  @{profileQuery.data.username}
                </p>
                {profileQuery.data.remark !== '' ? (
                  <p className="mt-2 line-clamp-3 text-xs text-muted-foreground">
                    {profileQuery.data.remark}
                  </p>
                ) : null}
              </div>

              <Separator />

              <dl className="space-y-3 text-sm">
                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">
                    {t('system:users.form.statusLabel')}
                  </dt>
                  <dd>
                    <Badge variant={profileQuery.data.status === 1 ? 'secondary' : 'destructive'}>
                      {profileQuery.data.status === 1
                        ? t('system:profile.overview.enabledBadge')
                        : t('system:profile.overview.disabledBadge')}
                    </Badge>
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">
                    {t('system:profile.overview.dept')}
                  </dt>
                  <dd className="text-right font-medium text-foreground">
                    {profileQuery.data.dept_name ?? t('system:profile.overview.unassignedDept')}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">
                    {t('system:profile.overview.roles')}
                  </dt>
                  <dd className="flex flex-wrap justify-end gap-1.5">
                    {profileQuery.data.roles.length > 0 ? (
                      profileQuery.data.roles.map((role) => (
                        <Badge key={String(role.id)} variant="outline">
                          {role.name}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-muted-foreground">
                        {profileQuery.data.is_super_admin
                          ? t('system:profile.overview.superAdminBadge')
                          : t('system:profile.overview.noRoles')}
                      </span>
                    )}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">
                    {t('system:profile.overview.dataScope')}
                  </dt>
                  <dd className="text-right font-medium text-foreground">
                    {describeDataScope(
                      profileQuery.data.data_scope,
                      profileQuery.data.is_super_admin,
                      (key, opts) => (opts ? t(`system:${key}`, opts) : t(`system:${key}`))
                    )}
                  </dd>
                </div>

                <Separator />

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">
                    {t('system:profile.overview.createdAt')}
                  </dt>
                  <dd className="text-right text-foreground">
                    {formatDateTime(profileQuery.data.created_at)}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">
                    {t('system:profile.overview.lastLoginAt')}
                  </dt>
                  <dd className="text-right text-foreground">
                    {formatDateTime(profileQuery.data.last_login_at)}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">
                    {t('system:profile.overview.lastLoginIp')}
                  </dt>
                  <dd className="text-right font-mono text-xs text-foreground">
                    {profileQuery.data.last_login_ip ?? '—'}
                  </dd>
                </div>
              </dl>
            </CardContent>
          </Card>

          {/* 右侧：直接纵向平铺基础资料、修改密码与在线会话三张卡片（无 Tab 切换） */}
          <div className="space-y-6 lg:col-span-8">
            <ProfileBasicInfoCard profile={profileQuery.data} />
            <ProfilePasswordCard />
            <ProfileSessionsCard />
          </div>
        </div>
      )}
    </div>
  );
}
