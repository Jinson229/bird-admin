import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { useAuth } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { ApiError } from '@/common/http/errors';
import type { AccountActionDialogProps } from '@/common/module/types';
import { useSubmitLock } from '@/common/navigation/TabsProvider';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { changeCurrentPassword } from '../api/auth';
import { changePasswordSchema, type ChangePasswordFormValues } from '../types';

const CHANGE_PASSWORD_MUTATION_KEY = ['system', 'auth', 'change-password'] as const;

/**
 * 当前登录账号修改个人密码弹窗（经 systemModule.accountActions 注册至账号菜单）。
 * 修改成功后展示成功提示、清空本地会话与查询缓存，并跳转至 /login 重新认证。
 */
export function ChangePasswordDialog({ open, onOpenChange }: AccountActionDialogProps) {
  const { clearSession } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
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
  useSubmitLock(isPending, 'change-password');

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) {
      return;
    }
    if (!nextOpen) {
      reset();
      setFormError(null);
    }
    onOpenChange(nextOpen);
  };

  const onSubmit = handleSubmit(async (values) => {
    if (isPending || queryClient.isMutating({ mutationKey: CHANGE_PASSWORD_MUTATION_KEY }) > 0) {
      return;
    }
    setFormError(null);
    try {
      await changePasswordMutation.mutateAsync(values);
      reset();
      setFormError(null);
      onOpenChange(false);
      notify.success('密码修改成功，请重新登录');
      clearSession();
      void navigate('/login', { replace: true });
    } catch (err: unknown) {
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
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      disablePointerDismissal={isPending}
    >
      <DialogContent showCloseButton={!isPending} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>修改个人密码</DialogTitle>
          <DialogDescription>
            修改成功后，当前账号在所有设备上的登录会话将立即失效并需重新登录。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
          <FieldGroup>
            {formError ? (
              <Alert variant="destructive">
                <AlertCircle aria-hidden="true" />
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <Field data-invalid={Boolean(errors.current_password) || undefined}>
              <FieldLabel htmlFor="change-pwd-current">当前密码</FieldLabel>
              <Input
                id="change-pwd-current"
                type="password"
                autoComplete="current-password"
                aria-invalid={Boolean(errors.current_password)}
                disabled={isPending}
                {...register('current_password')}
              />
              <FieldError errors={[errors.current_password]} />
            </Field>

            <Field data-invalid={Boolean(errors.new_password) || undefined}>
              <FieldLabel htmlFor="change-pwd-new">新密码</FieldLabel>
              <Input
                id="change-pwd-new"
                type="password"
                autoComplete="new-password"
                aria-invalid={Boolean(errors.new_password)}
                disabled={isPending}
                {...register('new_password')}
              />
              <FieldError errors={[errors.new_password]} />
            </Field>

            <Field data-invalid={Boolean(errors.new_password_confirmation) || undefined}>
              <FieldLabel htmlFor="change-pwd-confirm">确认新密码</FieldLabel>
              <Input
                id="change-pwd-confirm"
                type="password"
                autoComplete="new-password"
                aria-invalid={Boolean(errors.new_password_confirmation)}
                disabled={isPending}
                {...register('new_password_confirmation')}
              />
              <FieldError errors={[errors.new_password_confirmation]} />
            </Field>
          </FieldGroup>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => handleOpenChange(false)}
            >
              取消
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <>
                  <Spinner aria-hidden="true" />
                  提交中...
                </>
              ) : (
                '确认修改'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
