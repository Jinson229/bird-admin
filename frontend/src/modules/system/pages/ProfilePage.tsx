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
import { useCallback, useEffect, useRef, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { useAuth, type BackendAuthDataScope } from '@/common/auth/AuthProvider';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableTextarea } from '@/common/components/ClearableTextarea';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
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
  changePasswordSchema,
  emptyStringToNull,
  profileFormSchema,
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
  isSuperAdmin: boolean
): string {
  if (isSuperAdmin || scope?.all) {
    return '全部数据';
  }
  const deptCount = scope?.dept_ids?.length ?? 0;
  if (deptCount > 0) {
    return scope?.self_only ? `覆盖 ${deptCount} 个部门及本人数据` : `覆盖 ${deptCount} 个部门`;
  }
  return '仅本人数据';
}

function isMobileUserAgent(userAgent: string): boolean {
  return /iphone|ipad|android|mobile/i.test(userAgent);
}

/** 将原始 User-Agent 提取为简洁可读的浏览器/平台摘要，完整原文保留在 title 提示中。 */
function summarizeUserAgent(userAgent: string): string {
  const trimmed = userAgent.trim();
  if (trimmed === '') {
    return '未知设备';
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
  const { refreshUser, getSessionEpoch } = useAuth();
  const isMounted = useIsMounted();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);
  const lastSyncedSignatureRef = useRef<string>('');

  const {
    control,
    handleSubmit,
    setError,
    reset,
    formState: { errors, isDirty },
  } = useForm<ProfileFormValues>({
    resolver: zodResolver(profileFormSchema),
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
      notify.success('个人资料已更新', { id: 'profile-update' });

      try {
        await refreshUser();
      } catch {
        if (isStale()) {
          return;
        }
        notify.warning('个人资料已保存，侧边栏信息同步稍后生效', {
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
        setFormError(err.message || '保存个人资料失败，请重试。');
        return;
      }
      setFormError('网络异常，请稍后重试。');
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <UserRound className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>基础资料</span>
        </CardTitle>
        <CardDescription>
          维护对外展示昵称、联系方式与自我简介；邮箱和手机号留空后保存将清除原值。
        </CardDescription>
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
                <FieldLabel htmlFor="profile-nickname">昵称</FieldLabel>
                <Controller
                  control={control}
                  name="nickname"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-nickname"
                      type="text"
                      autoComplete="nickname"
                      clearLabel="清除昵称"
                      aria-invalid={Boolean(errors.nickname)}
                      disabled={isPending}
                    />
                  )}
                />
                <FieldError errors={[errors.nickname]} />
              </Field>

              <Field data-invalid={Boolean(errors.phone) || undefined}>
                <FieldLabel htmlFor="profile-phone">手机号</FieldLabel>
                <Controller
                  control={control}
                  name="phone"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-phone"
                      type="tel"
                      autoComplete="tel"
                      placeholder="可选，留空即清除"
                      clearLabel="清除手机号"
                      aria-invalid={Boolean(errors.phone)}
                      disabled={isPending}
                    />
                  )}
                />
                <FieldError errors={[errors.phone]} />
              </Field>
            </div>

            <Field data-invalid={Boolean(errors.email) || undefined}>
              <FieldLabel htmlFor="profile-email">邮箱</FieldLabel>
              <Controller
                control={control}
                name="email"
                render={({ field }) => (
                  <ClearableInput
                    {...field}
                    id="profile-email"
                    type="email"
                    autoComplete="email"
                    placeholder="可选，留空即清除"
                    clearLabel="清除邮箱"
                    aria-invalid={Boolean(errors.email)}
                    disabled={isPending}
                  />
                )}
              />
              <FieldError errors={[errors.email]} />
            </Field>

            <Field data-invalid={Boolean(errors.remark) || undefined}>
              <FieldLabel htmlFor="profile-remark">自我简介</FieldLabel>
              <Controller
                control={control}
                name="remark"
                render={({ field }) => (
                  <ClearableTextarea
                    {...field}
                    id="profile-remark"
                    rows={3}
                    placeholder="介绍一下你的职责或常用联系说明（最多 255 字）"
                    clearLabel="清除自我简介"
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
              重置
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <>
                  <Spinner aria-hidden="true" />
                  保存中...
                </>
              ) : (
                '保存修改'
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
  const { clearSession, getSessionEpoch } = useAuth();
  const isMounted = useIsMounted();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    control,
    handleSubmit,
    setError,
    reset,
    formState: { errors },
  } = useForm<ChangePasswordFormValues>({
    resolver: zodResolver(changePasswordSchema),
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
      notify.success('密码修改成功，请重新登录');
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
          setFormError('密码已更新，但会话清理暂不可用，请重新登录或联系管理员。');
          return;
        }
        setFormError(err.message || '修改密码失败，请重试。');
        return;
      }
      setFormError('网络异常，请稍后重试。');
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>修改密码</span>
        </CardTitle>
        <CardDescription>
          修改成功后，当前账号在所有设备上的登录会话将立即失效并需重新登录。
        </CardDescription>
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
              <FieldLabel htmlFor="profile-pwd-current">当前密码</FieldLabel>
              <Controller
                control={control}
                name="current_password"
                render={({ field }) => (
                  <ClearableInput
                    {...field}
                    id="profile-pwd-current"
                    type="password"
                    autoComplete="current-password"
                    clearLabel="清除当前密码"
                    aria-invalid={Boolean(errors.current_password)}
                    disabled={isPending}
                  />
                )}
              />
              <FieldError errors={[errors.current_password]} />
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field data-invalid={Boolean(errors.new_password) || undefined}>
                <FieldLabel htmlFor="profile-pwd-new">新密码</FieldLabel>
                <Controller
                  control={control}
                  name="new_password"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-pwd-new"
                      type="password"
                      autoComplete="new-password"
                      clearLabel="清除新密码"
                      aria-invalid={Boolean(errors.new_password)}
                      disabled={isPending}
                    />
                  )}
                />
                <FieldError errors={[errors.new_password]} />
              </Field>

              <Field data-invalid={Boolean(errors.new_password_confirmation) || undefined}>
                <FieldLabel htmlFor="profile-pwd-confirm">确认新密码</FieldLabel>
                <Controller
                  control={control}
                  name="new_password_confirmation"
                  render={({ field }) => (
                    <ClearableInput
                      {...field}
                      id="profile-pwd-confirm"
                      type="password"
                      autoComplete="new-password"
                      clearLabel="清除确认新密码"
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
                  提交中...
                </>
              ) : (
                '确认修改密码'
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
    successMessage: '在线会话已刷新',
    errorMessage: '刷新在线会话失败',
  });

  const items = sessionsQuery.data?.items ?? [];
  const otherSessionsCount = items.filter((item) => !item.is_current).length;
  const errorObj = sessionsQuery.error;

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
              <span>在线会话</span>
            </CardTitle>
            <CardDescription>
              查看当前账号在各设备的活跃登录会话；下线其他设备不会影响当前登录状态。
            </CardDescription>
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
              <span>刷新</span>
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
              <span>下线其他全部设备</span>
            </Button>
          </div>
        </CardHeader>

        <CardContent>
          {sessionsQuery.isPending ? (
            <LoadingView label="正在加载在线会话..." />
          ) : sessionsQuery.isError ? (
            <ErrorView
              title="在线会话加载失败"
              message={errorObj instanceof ApiError ? errorObj.message : '网络异常，请稍后重试。'}
              requestId={errorObj instanceof ApiError ? errorObj.requestId : null}
              onRetry={() => void sessionsQuery.refetch()}
            />
          ) : items.length === 0 ? (
            <EmptyView title="暂无在线会话" description="当前账号暂无可展示的活跃登录设备。" />
          ) : (
            <ul className="divide-y rounded-lg border" aria-label="在线会话列表">
              {items.map((session) => {
                const mobile = isMobileUserAgent(session.user_agent);
                const summary = summarizeUserAgent(session.user_agent);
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
                            <Badge variant="secondary">当前设备</Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>IP：{session.ip || '未知'}</span>
                          <span>登录时间：{formatDateTime(session.issued_at)}</span>
                          <span>有效期至：{formatDateTime(session.expires_at)}</span>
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
                          下线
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
        title={confirmState?.kind === 'others' ? '下线其他全部设备' : '下线在线设备'}
        description={
          confirmState?.kind === 'others'
            ? `确定立即下线除当前设备外的其余 ${confirmState.count} 台在线设备吗？下线后对应设备需重新登录。`
            : confirmState?.kind === 'single'
              ? `确定立即下线设备「${summarizeUserAgent(confirmState.session.user_agent)}」（IP：${confirmState.session.ip || '未知'}）吗？下线后该设备将立即失效。`
              : ''
        }
        confirmLabel="确认下线"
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
              res.revoked_count > 0
                ? `已下线 ${res.revoked_count} 台其他在线设备`
                : '当前没有其他在线设备需要下线',
              { id: 'profile-revoke-others' }
            );
          } else {
            await revokeCurrentSession(confirmState.session.session_id);
            if (isStale()) {
              return;
            }
            notify.success('已下线该在线设备', { id: 'profile-revoke-single' });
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
  const profileQuery = useQuery({
    queryKey: PROFILE_QUERY_KEY,
    queryFn: ({ signal }) => fetchCurrentProfile(signal),
  });

  useRestoreTabScroll('/profile', !profileQuery.isPending);

  const profileError = profileQuery.error;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">个人中心</h1>
      </div>

      {profileQuery.isPending ? (
        <LoadingView label="正在加载个人资料..." />
      ) : profileQuery.isError ? (
        <ErrorView
          title="个人资料加载失败"
          message={
            profileError instanceof ApiError ? profileError.message : '网络异常，请稍后重试。'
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
                    <Badge variant="secondary">超级管理员</Badge>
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
                  <dt className="shrink-0 text-muted-foreground">账号状态</dt>
                  <dd>
                    <Badge variant={profileQuery.data.status === 1 ? 'secondary' : 'destructive'}>
                      {profileQuery.data.status === 1 ? '正常' : '已禁用'}
                    </Badge>
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">所属部门</dt>
                  <dd className="text-right font-medium text-foreground">
                    {profileQuery.data.dept_name ?? '未分配'}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">所属角色</dt>
                  <dd className="flex flex-wrap justify-end gap-1.5">
                    {profileQuery.data.roles.length > 0 ? (
                      profileQuery.data.roles.map((role) => (
                        <Badge key={String(role.id)} variant="outline">
                          {role.name}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-muted-foreground">
                        {profileQuery.data.is_super_admin ? '全局超级管理员' : '未分配角色'}
                      </span>
                    )}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">数据范围</dt>
                  <dd className="text-right font-medium text-foreground">
                    {describeDataScope(
                      profileQuery.data.data_scope,
                      profileQuery.data.is_super_admin
                    )}
                  </dd>
                </div>

                <Separator />

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">注册时间</dt>
                  <dd className="text-right text-foreground">
                    {formatDateTime(profileQuery.data.created_at)}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">最近登录</dt>
                  <dd className="text-right text-foreground">
                    {formatDateTime(profileQuery.data.last_login_at)}
                  </dd>
                </div>

                <div className="flex items-start justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">最近登录 IP</dt>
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
