import { AlertCircle, Inbox, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';

export interface LoadingViewProps {
  label?: string;
}

/** 统一异步加载占位视图：基于 shadcn Spinner 与 Skeleton 原语组合，供壳层与业务模块复用。 */
export function LoadingView({ label }: LoadingViewProps) {
  const { t } = useTranslation('common');
  const resolvedLabel = label ?? t('states.loading');

  return (
    <div role="status" aria-label={resolvedLabel} className="space-y-4 p-6">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" />
        <span>{resolvedLabel}</span>
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
      </div>
    </div>
  );
}

export interface EmptyViewProps {
  title?: string;
  description?: string;
}

/** 统一空数据状态视图：基于 shadcn Empty 标准原语构建。 */
export function EmptyView({ title, description }: EmptyViewProps) {
  const { t } = useTranslation('common');
  const resolvedTitle = title ?? t('states.emptyTitle');
  const resolvedDescription = description ?? t('states.emptyDescription');

  return (
    <Empty className="mx-auto max-w-md border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Inbox aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{resolvedTitle}</EmptyTitle>
        <EmptyDescription>{resolvedDescription}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export interface ErrorViewProps {
  title?: string;
  message?: string;
  requestId?: string | null;
  onRetry?: () => void;
}

/** 统一错误提示视图：基于 shadcn Empty 与 Button 原语，可选展示链路 Request ID 与重试动作。 */
export function ErrorView({ title, message, requestId, onRetry }: ErrorViewProps) {
  const { t } = useTranslation('common');
  const resolvedTitle = title ?? t('states.errorTitle');
  const resolvedMessage = message ?? t('states.errorMessage');

  return (
    <Empty role="alert" className="mx-auto max-w-md border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <AlertCircle className="text-destructive" aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{resolvedTitle}</EmptyTitle>
        <EmptyDescription>{resolvedMessage}</EmptyDescription>
      </EmptyHeader>
      {requestId || onRetry ? (
        <EmptyContent>
          {requestId ? (
            <p className="font-mono text-xs text-muted-foreground">Request ID: {requestId}</p>
          ) : null}
          {onRetry ? (
            <Button type="button" variant="outline" onClick={onRetry}>
              {t('states.retry')}
            </Button>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export interface ForbiddenViewProps {
  permission?: string;
}

/** 统一 403 无权限状态视图：基于 shadcn Empty 原语呈现缺失权限码。 */
export function ForbiddenView({ permission }: ForbiddenViewProps) {
  const { t } = useTranslation('common');

  return (
    <Empty role="alert" className="mx-auto max-w-md border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ShieldAlert className="text-destructive" aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{t('states.forbiddenTitle')}</EmptyTitle>
        <EmptyDescription>
          {permission
            ? t('states.forbiddenMissingPermission', { permission })
            : t('states.forbiddenDefault')}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
