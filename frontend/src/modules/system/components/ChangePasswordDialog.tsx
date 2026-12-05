import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { useAuth } from '@/common/auth/AuthProvider';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useSubmitLock } from '@/common/hooks/useSubmitLock';
import { ApiError } from '@/common/http/errors';
import type { AccountActionDialogProps } from '@/common/module/types';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { changeCurrentPassword } from '../api/auth';
import { changePasswordSchema, type ChangePasswordFormValues } from '../types';

/**
 * 当前登录账号修改个人密码弹窗（经 systemModule.accountActions 注册至顶栏）。
 * 修改成功后立即清空本地会话与查询缓存，并跳转至 /login 重新认证。
 */
export function ChangePasswordDialog({ open, onOpenChange }: AccountActionDialogProps) {
  const { clearSession } = useAuth();
  const navigate = useNavigate();
  const submitLock = useSubmitLock();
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

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submitLock.isSubmitting) {
      return;
    }
    if (!nextOpen) {
      reset();
      setFormError(null);
    }
    onOpenChange(nextOpen);
  };

  const onSubmit = handleSubmit(async (values) => {
    await submitLock.run(async () => {
      setFormError(null);
      try {
        await changeCurrentPassword(values);
        reset();
        setFormError(null);
        onOpenChange(false);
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
  });

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} preventClose={submitLock.isSubmitting}>
      <DialogHeader>
        <DialogTitle>修改个人密码</DialogTitle>
        <DialogDescription>修改成功后，当前账号在所有设备上的登录会话将立即失效并需重新登录。</DialogDescription>
      </DialogHeader>

      <form onSubmit={(e) => void onSubmit(e)} className="mt-4 space-y-4" noValidate>
        {formError ? <Alert variant="destructive">{formError}</Alert> : null}

        <div className="space-y-1.5">
          <Label htmlFor="change-pwd-current">当前密码</Label>
          <Input
            id="change-pwd-current"
            type="password"
            autoComplete="current-password"
            disabled={submitLock.isSubmitting}
            {...register('current_password')}
          />
          {errors.current_password ? (
            <p role="alert" className="text-xs text-destructive">
              {errors.current_password.message}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="change-pwd-new">新密码</Label>
          <Input
            id="change-pwd-new"
            type="password"
            autoComplete="new-password"
            disabled={submitLock.isSubmitting}
            {...register('new_password')}
          />
          {errors.new_password ? (
            <p role="alert" className="text-xs text-destructive">
              {errors.new_password.message}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="change-pwd-confirm">确认新密码</Label>
          <Input
            id="change-pwd-confirm"
            type="password"
            autoComplete="new-password"
            disabled={submitLock.isSubmitting}
            {...register('new_password_confirmation')}
          />
          {errors.new_password_confirmation ? (
            <p role="alert" className="text-xs text-destructive">
              {errors.new_password_confirmation.message}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitLock.isSubmitting}
            onClick={() => handleOpenChange(false)}
          >
            取消
          </Button>
          <Button type="submit" disabled={submitLock.isSubmitting}>
            {submitLock.isSubmitting ? '提交中...' : '确认修改'}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
