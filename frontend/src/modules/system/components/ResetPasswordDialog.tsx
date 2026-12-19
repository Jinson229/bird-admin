import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { ClearableInput } from '@/common/components/ClearableInput';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useRevalidateErrorsOnLocaleChange } from '@/common/forms/useRevalidateErrorsOnLocaleChange';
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
  createResetPasswordFormSchema,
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
  const { t } = useTranslation(['system', 'common']);
  const [formError, setFormError] = useState<string | null>(null);
  const schema = useMemo(() => createResetPasswordFormSchema((key) => t(`system:${key}`)), [t]);

  const {
    register,
    handleSubmit,
    setError,
    trigger,
    formState: { errors },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      new_password: '',
      new_password_confirmation: '',
    },
  });

  useRevalidateErrorsOnLocaleChange({
    errors,
    trigger,
    disabled: isPending,
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const executed = await onSubmitValues(targetUser.id, values);
      if (!executed) {
        return;
      }
      notify.success(t('system:users.toasts.passwordReset'));
      onSuccess();
      onClose();
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        setFormError(err.message || t('system:users.resetPassword.failed'));
        return;
      }
      setFormError(t('system:users.resetPassword.networkError'));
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
          <FieldLabel htmlFor="reset-pwd-new">
            {t('system:users.resetPassword.newPasswordLabel')}
          </FieldLabel>
          <ClearableInput
            id="reset-pwd-new"
            type="password"
            placeholder={t('system:users.resetPassword.newPasswordPlaceholder')}
            clearLabel={t('system:users.resetPassword.clearNewPassword')}
            aria-invalid={Boolean(errors.new_password)}
            disabled={isPending}
            {...register('new_password')}
          />
          <FieldError errors={[errors.new_password]} />
        </Field>

        <Field data-invalid={Boolean(errors.new_password_confirmation) || undefined}>
          <FieldLabel htmlFor="reset-pwd-confirm">
            {t('system:users.resetPassword.confirmPasswordLabel')}
          </FieldLabel>
          <ClearableInput
            id="reset-pwd-confirm"
            type="password"
            placeholder={t('system:users.resetPassword.confirmPasswordPlaceholder')}
            clearLabel={t('system:users.resetPassword.clearConfirmPassword')}
            aria-invalid={Boolean(errors.new_password_confirmation)}
            disabled={isPending}
            {...register('new_password_confirmation')}
          />
          <FieldError errors={[errors.new_password_confirmation]} />
        </Field>
      </FieldGroup>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Spinner aria-hidden="true" />
              {t('system:users.resetPassword.submitting')}
            </>
          ) : (
            t('system:users.resetPassword.submit')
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
  const { t } = useTranslation('system');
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
          <DialogTitle>
            {t('users.resetPassword.title', { name: targetUser?.username ?? '' })}
          </DialogTitle>
          <DialogDescription>{t('users.resetPassword.description')}</DialogDescription>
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
