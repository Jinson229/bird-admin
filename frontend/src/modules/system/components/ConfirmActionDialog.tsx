import { useState } from 'react';
import { useSubmitLock } from '@/common/hooks/useSubmitLock';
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

export interface ConfirmActionDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}

/** 高危操作（删除、强制下线、禁用）二次确认弹窗，内置防重复提交锁与错误回显。 */
export function ConfirmActionDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  onOpenChange,
  onConfirm,
}: ConfirmActionDialogProps) {
  const submitLock = useSubmitLock();
  const [actionError, setActionError] = useState<string | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submitLock.isSubmitting) {
      return;
    }
    if (!nextOpen) {
      setActionError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleConfirm = async () => {
    await submitLock.run(async () => {
      setActionError(null);
      try {
        await onConfirm();
        setActionError(null);
        onOpenChange(false);
      } catch (err: unknown) {
        if (err instanceof ApiError) {
          setActionError(err.message || '操作失败，请重试。');
          return;
        }
        setActionError('网络异常，请稍后重试。');
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} preventClose={submitLock.isSubmitting}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>

      {actionError ? (
        <Alert variant="destructive" className="mt-4">
          {actionError}
        </Alert>
      ) : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={submitLock.isSubmitting}
          onClick={() => handleOpenChange(false)}
        >
          取消
        </Button>
        <Button
          type="button"
          variant={destructive ? 'destructive' : 'default'}
          disabled={submitLock.isSubmitting}
          onClick={() => void handleConfirm()}
        >
          {submitLock.isSubmitting ? '处理中...' : confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
