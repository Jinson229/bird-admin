import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';
import { notify } from '@/common/feedback/notify';
import { ApiError } from '@/common/http/errors';
import { useSubmitLock } from '@/common/navigation/TabsProvider';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Spinner } from '@/components/ui/spinner';

const CONFIRM_ACTION_MUTATION_KEY = ['system', 'users', 'confirm-action'] as const;

export interface ConfirmActionDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  successMessage?: string;
  destructive?: boolean;
  /** 按模块/资源动作区分的 mutationKey，防止不同资源间误互锁，同时在重新挂载时维持同操作防重。 */
  mutationKey?: readonly unknown[];
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}

/**
 * 高危操作（删除、强制下线、禁用/启用）二次确认弹窗：
 * 基于标准 shadcn AlertDialog 与 TanStack Query useMutation 实现防重复提交锁定、
 * 提交期间关闭与离页拦截、错误保留回显与成功 Toast 反馈。
 */
export function ConfirmActionDialog({
  open,
  title,
  description,
  confirmLabel,
  successMessage,
  destructive = false,
  mutationKey = CONFIRM_ACTION_MUTATION_KEY,
  onOpenChange,
  onConfirm,
}: ConfirmActionDialogProps) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const confirmMutation = useMutation({
    mutationKey,
    mutationFn: () => onConfirm(),
  });

  const isPending = confirmMutation.isPending;
  useSubmitLock(isPending, `confirm:${JSON.stringify(mutationKey)}`);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) {
      return;
    }
    if (!nextOpen) {
      setActionError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleConfirm = async () => {
    if (isPending || queryClient.isMutating({ mutationKey }) > 0) {
      return;
    }
    setActionError(null);
    try {
      await confirmMutation.mutateAsync();
      setActionError(null);
      if (successMessage) {
        notify.success(successMessage);
      }
      onOpenChange(false);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setActionError(err.message || '操作失败，请重试。');
        return;
      }
      setActionError('网络异常，请稍后重试。');
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>

        {actionError ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertDescription>{actionError}</AlertDescription>
          </Alert>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>取消</AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            disabled={isPending}
            onClick={() => void handleConfirm()}
          >
            {isPending ? (
              <>
                <Spinner aria-hidden="true" />
                处理中...
              </>
            ) : (
              confirmLabel
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
