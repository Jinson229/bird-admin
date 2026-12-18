import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { ClearableInput } from '@/common/components/ClearableInput';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { ApiError } from '@/common/http/errors';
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
import { Spinner } from '@/components/ui/spinner';
import { resetSystemUserPassword } from '../api/users';
import {
  resetPasswordFormSchema,
  type ResetPasswordFormValues,
  type SystemUserRecord,
} from '../types';

const RESET_PASSWORD_MUTATION_KEY = ['system', 'users', 'reset-password'] as const;

export interface ResetPasswordDialogProps {
  targetUser: SystemUserRecord | null;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

function ResetPasswordForm({
  targetUser,
  isPending,
  onSubmitValues,
  onClose,
  onSuccess,
}: {
  targetUser: SystemUserRecord;
  isPending: boolean;
  onSubmitValues: (
    userId: number | string,
    values: ResetPasswordFormValues
  ) => Promise<boolean>;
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
    setFormError(null);
    try {
      const executed = await onSubmitValues(targetUser.id, values);
      if (!executed) {
        return;
      }
      notify.success(`已重置「${targetUser.username}」的密码`);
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

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
      <FieldGroup>
        {formError ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}

        <Field data-invalid={Boolean(errors.new_password) || undefined}>
          <FieldLabel htmlFor="reset-pwd-new">新密码</FieldLabel>
          <ClearableInput
            id="reset-pwd-new"
            type="password"
            clearLabel="清除新密码"
            aria-invalid={Boolean(errors.new_password)}
            disabled={isPending}
            {...register('new_password')}
          />
          <FieldError errors={[errors.new_password]} />
        </Field>

        <Field data-invalid={Boolean(errors.new_password_confirmation) || undefined}>
          <FieldLabel htmlFor="reset-pwd-confirm">确认新密码</FieldLabel>
          <ClearableInput
            id="reset-pwd-confirm"
            type="password"
            clearLabel="清除确认新密码"
            aria-invalid={Boolean(errors.new_password_confirmation)}
            disabled={isPending}
            {...register('new_password_confirmation')}
          />
          <FieldError errors={[errors.new_password_confirmation]} />
        </Field>
      </FieldGroup>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Spinner aria-hidden="true" />
              重置中...
            </>
          ) : (
            '确认重置'
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** 重置目标管理员密码弹窗：外层持有 useMutation 状态并在提交期间阻断关闭。 */
export function ResetPasswordDialog({
  targetUser,
  onOpenChange,
  onSuccess,
}: ResetPasswordDialogProps) {
  const queryClient = useQueryClient();

  const resetMutation = useMutation({
    mutationKey: RESET_PASSWORD_MUTATION_KEY,
    mutationFn: ({
      userId,
      values,
    }: {
      userId: number | string;
      values: ResetPasswordFormValues;
    }) => resetSystemUserPassword(userId, values),
  });

  const isPending = resetMutation.isPending;
  useSubmitLock(isPending, 'reset-password');

  const handleSubmitValues = async (
    userId: number | string,
    values: ResetPasswordFormValues
  ): Promise<boolean> => {
    if (
      isPending ||
      queryClient.isMutating({ mutationKey: RESET_PASSWORD_MUTATION_KEY }) > 0
    ) {
      return false;
    }
    await resetMutation.mutateAsync({ userId, values });
    return true;
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) {
      return;
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog
      open={targetUser !== null}
      onOpenChange={handleOpenChange}
      disablePointerDismissal={isPending}
    >
      <DialogContent showCloseButton={!isPending} className="sm:max-w-md">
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
            isPending={isPending}
            onSubmitValues={handleSubmitValues}
            onClose={() => onOpenChange(false)}
            onSuccess={onSuccess}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
