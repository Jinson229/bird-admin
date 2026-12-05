import { AlertCircle, Inbox, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

export interface LoadingViewProps {
  label?: string;
}

/** 统一异步加载占位视图，供壳层与各业务模块复用。 */
export function LoadingView({ label = '正在加载...' }: LoadingViewProps) {
  return (
    <div role="status" aria-label={label} className="space-y-3 p-6">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

export interface EmptyViewProps {
  title?: string;
  description?: string;
}

/** 统一空数据状态视图。 */
export function EmptyView({
  title = '暂无数据',
  description = '当前筛选条件下没有可展示的记录。',
}: EmptyViewProps) {
  return (
    <Card className="mx-auto max-w-md border-dashed text-center">
      <CardHeader className="items-center">
        <Inbox className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
    </Card>
  );
}

export interface ErrorViewProps {
  title?: string;
  message?: string;
  requestId?: string | null;
  onRetry?: () => void;
}

/** 统一错误提示视图，可选展示链路 Request ID 与重试操作。 */
export function ErrorView({
  title = '加载失败',
  message = '请求未能完成，请稍后重试。',
  requestId,
  onRetry,
}: ErrorViewProps) {
  return (
    <Card role="alert" className="mx-auto max-w-md text-center">
      <CardHeader className="items-center">
        <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{message}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {requestId ? (
          <p className="font-mono text-xs text-muted-foreground">Request ID: {requestId}</p>
        ) : null}
        {onRetry ? (
          <Button type="button" variant="outline" onClick={onRetry}>
            重试
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

export interface ForbiddenViewProps {
  permission?: string;
}

/** 统一 403 无权限状态视图。 */
export function ForbiddenView({ permission }: ForbiddenViewProps) {
  return (
    <Card role="alert" className="mx-auto max-w-md text-center">
      <CardHeader className="items-center">
        <ShieldAlert className="h-8 w-8 text-destructive" aria-hidden="true" />
        <CardTitle className="text-base">403 无访问权限</CardTitle>
        <CardDescription>
          {permission
            ? `当前账号缺少权限标识：${permission}`
            : '当前账号无权访问该资源或执行此操作。'}
        </CardDescription>
      </CardHeader>
    </Card>
  );
}
