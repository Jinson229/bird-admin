import { AlertCircle, Inbox, ShieldAlert } from 'lucide-react';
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
export function LoadingView({ label = '正在加载...' }: LoadingViewProps) {
  return (
    <div role="status" aria-label={label} className="space-y-4 p-6">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" />
        <span>{label}</span>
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
export function EmptyView({
  title = '暂无数据',
  description = '当前筛选条件下没有可展示的记录。',
}: EmptyViewProps) {
  return (
    <Empty className="mx-auto max-w-md border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Inbox aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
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
export function ErrorView({
  title = '加载失败',
  message = '请求未能完成，请稍后重试。',
  requestId,
  onRetry,
}: ErrorViewProps) {
  return (
    <Empty role="alert" className="mx-auto max-w-md border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <AlertCircle className="text-destructive" aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
      </EmptyHeader>
      {requestId || onRetry ? (
        <EmptyContent>
          {requestId ? (
            <p className="font-mono text-xs text-muted-foreground">Request ID: {requestId}</p>
          ) : null}
          {onRetry ? (
            <Button type="button" variant="outline" onClick={onRetry}>
              重试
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
  return (
    <Empty role="alert" className="mx-auto max-w-md border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ShieldAlert className="text-destructive" aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>403 无访问权限</EmptyTitle>
        <EmptyDescription>
          {permission
            ? `当前账号缺少权限标识：${permission}`
            : '当前账号无权访问该资源或执行此操作。'}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
