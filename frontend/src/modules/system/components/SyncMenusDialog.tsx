import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { notify } from '@/common/feedback/notify';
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
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { syncSystemMenus } from '../api/menus';
import type { SyncMenusPayload, SyncMenusResult } from '../types';

const SYNC_MENUS_MUTATION_KEY = ['system', 'menus', 'sync'] as const;

export interface SyncMenusDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSynced: (result: SyncMenusResult) => void;
}

/**
 * 后台一键生成/同步模块路由权限菜单确认弹窗：
 * - 外层持有 useMutation 并锁定提交期间所有关闭入口，防止连点重复同步；
 * - 默认仅增量创建缺失菜单并同步技术绑定字段，保留后台自定义标题/图标/排序/显隐；
 * - 提供可选重置开关（对应 CLI --reset），按需将展示属性、层级与启用状态恢复为模块清单默认值。
 */
export function SyncMenusDialog({ open, onOpenChange, onSynced }: SyncMenusDialogProps) {
  const { t } = useTranslation(['system', 'common']);
  const queryClient = useQueryClient();
  const [resetDisplayMeta, setResetDisplayMeta] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const syncMutation = useMutation({
    mutationKey: SYNC_MENUS_MUTATION_KEY,
    mutationFn: (payload: SyncMenusPayload) => syncSystemMenus(payload),
  });

  const isPending = syncMutation.isPending;
  useSubmitLock(isPending, 'sync-menus');

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) {
      return;
    }
    if (!nextOpen) {
      setSyncError(null);
      setResetDisplayMeta(false);
    }
    onOpenChange(nextOpen);
  };

  const handleConfirm = async () => {
    if (isPending || queryClient.isMutating({ mutationKey: SYNC_MENUS_MUTATION_KEY }) > 0) {
      return;
    }

    setSyncError(null);
    try {
      const result = await syncMutation.mutateAsync({ reset: resetDisplayMeta });
      notify.success(
        t('system:menus.toasts.synced', {
          created: result.created,
          updated: result.updated,
          skipped: result.skipped,
        })
      );
      setSyncError(null);
      setResetDisplayMeta(false);
      onSynced(result);
      onOpenChange(false);
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setSyncError(err.message || t('system:menus.syncDialog.failed'));
        return;
      }
      setSyncError(t('system:menus.syncDialog.networkError'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal={isPending}>
      <DialogContent showCloseButton={!isPending} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('system:menus.syncDialog.title')}</DialogTitle>
          <DialogDescription>{t('system:menus.syncDialog.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {syncError ? (
            <Alert variant="destructive">
              <AlertCircle aria-hidden="true" />
              <AlertDescription>{syncError}</AlertDescription>
            </Alert>
          ) : null}

          <Field className="rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-1">
                <FieldLabel htmlFor="sync-menus-reset-switch">
                  {t('system:menus.syncDialog.resetLabel')}
                </FieldLabel>
                <FieldDescription>{t('system:menus.syncDialog.resetHint')}</FieldDescription>
              </div>
              <Switch
                id="sync-menus-reset-switch"
                checked={resetDisplayMeta}
                onCheckedChange={(checked) => setResetDisplayMeta(checked)}
                disabled={isPending}
              />
            </div>
          </Field>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={() => handleOpenChange(false)}
          >
            {t('common:actions.cancel')}
          </Button>
          <Button type="button" disabled={isPending} onClick={() => void handleConfirm()}>
            {isPending ? (
              <>
                <Spinner aria-hidden="true" />
                {t('system:menus.syncDialog.submitting')}
              </>
            ) : (
              t('system:menus.syncDialog.submit')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
