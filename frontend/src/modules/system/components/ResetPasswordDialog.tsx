import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useSubmitLock, type SubmitLockState } from '@/common/hooks/useSubmitLock';
import { ApiError } from '@/common/http/errors';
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
import { resetSystemUserPassword } from '../api/users';
import {
  resetPasswordFormSchema,
  type ResetPasswordFormValues,
  type SystemUserRecord,
} from '../types';

export interface ResetPasswordDialogProps {
  targetUser: SystemUserRecord | null;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

function ResetPasswordForm({
  targetUser,
  submitLock,
  onClose,
  onSuccess,
}: {
  targetUser: SystemUserRecord;
  submitLock: SubmitLockState;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordFormSchema),
    defaultValues: {
      new_password: '',
      new_password_confirmation: '',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    await submitLock.run(async () => {
      setFormError(null);
      try {
        await resetSystemUserPassword(targetUser.id, values);
        onSuccess();
        onClose();
      } catch (err: unknown) {
        if (applyApiValidationErrors(err, setError)) {
          return;
        }
        if (err instanceof ApiError) {
          setFormError(err.message || '重置密码失败');
          return;
        }
        setFormError('网络异常，请稍后重试。');
      }
    });
  });

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="mt-4 space-y-4" noValidate>
      {formError ? <Alert variant="destructive">{formError}</Alert> : null}

      <div className="space-y-1.5">
        <Label htmlFor="reset-pwd-new">新密码</Label>
        <Input
          id="reset-pwd-new"
          type="password"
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
        <Label htmlFor="reset-pwd-confirm">确认新密码</Label>
        <Input
          id="reset-pwd-confirm"
          type="password"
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
        <Button type="button" variant="outline" disabled={submitLock.isSubmitting} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={submitLock.isSubmitting}>
          {submitLock.isSubmitting ? '重置中...' : '确认重置'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** 重置目标管理员密码弹窗：外层持有提交锁并在提交期间禁止关闭。 */
export function ResetPasswordDialog({
  targetUser,
  onOpenChange,
  onSuccess,
}: ResetPasswordDialogProps) {
  const submitLock = useSubmitLock();

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submitLock.isSubmitting) {
      return;
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={targetUser !== null} onOpenChange={handleOpenChange} preventClose={submitLock.isSubmitting}>
      <DialogHeader>
        <DialogTitle>重置密码</DialogTitle>
        <DialogDescription>
          为管理员「{targetUser?.username ?? ''}」设置新密码，成功后将立即吊销其全部在线会话。
        </DialogDescription>
      </DialogHeader>
      {targetUser ? (
        <ResetPasswordForm
          key={`reset-${targetUser.id}`}
          targetUser={targetUser}
          submitLock={submitLock}
          onClose={() => onOpenChange(false)}
          onSuccess={onSuccess}
        />
      ) : null}
    </Dialog>
  );
}
