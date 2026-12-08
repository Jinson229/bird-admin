import { useQuery } from '@tanstack/react-query';
import { ErrorView, LoadingView } from '@/common/components/StateViews';
import { ApiError } from '@/common/http/errors';
import { formatDateTime } from '@/common/utils/dateTime';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { getOpsLoginLog, getOpsOperationLog } from '../api/logs';
import type { OpsId } from '../types';

/**
 * 优先按 JSON 美化缩进展示脱敏载荷；若内容因极端边界无法解析则安全回退纯文本，绝不崩溃。
 */
export function formatJsonPayloadSafely(raw: string | null): string {
  if (raw === null || raw.trim() === '') {
    return '-';
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

export interface LogDetailDialogProps {
  readonly mode: 'login' | 'operation';
  readonly logId: OpsId | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

function DetailRow({ label, value }: { readonly label: string; readonly value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-start gap-2 border-b border-border/60 py-2 text-sm last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0 break-all text-foreground">{value}</div>
    </div>
  );
}

/** 审计日志只读详情弹窗（登录日志 / 操作日志通用），按需拉取详情载荷并支持 JSON 格式化回退展示。 */
export function LogDetailDialog({ mode, logId, open, onOpenChange }: LogDetailDialogProps) {
  const loginQuery = useQuery({
    queryKey: ['ops', 'login-log-detail', logId !== null ? String(logId) : ''],
    queryFn: ({ signal }) => {
      if (logId === null) {
        return Promise.reject(new Error('Missing log id'));
      }
      return getOpsLoginLog(logId, signal);
    },
    enabled: open && mode === 'login' && logId !== null,
  });

  const operationQuery = useQuery({
    queryKey: ['ops', 'operation-log-detail', logId !== null ? String(logId) : ''],
    queryFn: ({ signal }) => {
      if (logId === null) {
        return Promise.reject(new Error('Missing log id'));
      }
      return getOpsOperationLog(logId, signal);
    },
    enabled: open && mode === 'operation' && logId !== null,
  });

  const activeQuery = mode === 'login' ? loginQuery : operationQuery;
  const errorObj = activeQuery.error;
  const errorRequestId = errorObj instanceof ApiError ? errorObj.requestId : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mode === 'login' ? '登录日志详情' : '操作日志详情'}</DialogTitle>
          <DialogDescription>
            {logId !== null ? `记录 ID: #${String(logId)}` : ''}
          </DialogDescription>
        </DialogHeader>

        {activeQuery.isPending ? (
          <LoadingView label="正在加载日志详情..." />
        ) : activeQuery.isError ? (
          <ErrorView
            title="加载日志详情失败"
            message={errorObj instanceof Error ? errorObj.message : '请稍后重试'}
            requestId={errorRequestId}
            onRetry={() => {
              void activeQuery.refetch();
            }}
          />
        ) : mode === 'login' && loginQuery.data ? (
          <div className="space-y-1">
            <DetailRow label="用户名" value={loginQuery.data.username || '-'} />
            <DetailRow label="昵称" value={loginQuery.data.nickname ?? '-'} />
            <DetailRow
              label="动作"
              value={loginQuery.data.action === 'logout' ? '退出登录' : '账号登录'}
            />
            <DetailRow
              label="结果"
              value={
                <Badge variant={loginQuery.data.status === 1 ? 'default' : 'destructive'}>
                  {loginQuery.data.status === 1 ? '成功' : '失败'}
                </Badge>
              }
            />
            <DetailRow label="失败原因" value={loginQuery.data.reason || '-'} />
            <DetailRow label="客户端 IP" value={loginQuery.data.client_ip || '-'} />
            <DetailRow
              label="X-Request-Id"
              value={<code className="text-xs">{loginQuery.data.request_id ?? '-'}</code>}
            />
            <DetailRow label="记录时间" value={formatDateTime(loginQuery.data.created_at)} />
            <DetailRow
              label="User-Agent"
              value={
                <pre className="whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs">
                  {loginQuery.data.user_agent || '-'}
                </pre>
              }
            />
          </div>
        ) : mode === 'operation' && operationQuery.data ? (
          <div className="space-y-1">
            <DetailRow
              label="操作描述"
              value={operationQuery.data.action_label || operationQuery.data.route_name || '-'}
            />
            <DetailRow
              label="操作人"
              value={
                operationQuery.data.nickname
                  ? `${operationQuery.data.username} (${operationQuery.data.nickname})`
                  : operationQuery.data.username || '-'
              }
            />
            <DetailRow
              label="请求接口"
              value={
                <span className="font-mono text-xs">
                  {operationQuery.data.method} {operationQuery.data.path}
                </span>
              }
            />
            <DetailRow label="路由名称" value={operationQuery.data.route_name ?? '-'} />
            <DetailRow label="权限码" value={operationQuery.data.permission_code ?? '-'} />
            <DetailRow
              label="响应状态"
              value={
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={operationQuery.data.http_status >= 400 ? 'destructive' : 'default'}
                  >
                    HTTP {operationQuery.data.http_status}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    code: {operationQuery.data.response_code} / {operationQuery.data.duration_ms} ms
                  </span>
                </div>
              }
            />
            <DetailRow label="错误摘要" value={operationQuery.data.error_message || '-'} />
            <DetailRow label="客户端 IP" value={operationQuery.data.client_ip || '-'} />
            <DetailRow
              label="X-Request-Id"
              value={<code className="text-xs">{operationQuery.data.request_id ?? '-'}</code>}
            />
            <DetailRow label="记录时间" value={formatDateTime(operationQuery.data.created_at)} />
            <DetailRow
              label="查询参数"
              value={
                <pre
                  data-testid="detail-request-query"
                  className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs"
                >
                  {formatJsonPayloadSafely(operationQuery.data.request_query)}
                </pre>
              }
            />
            <DetailRow
              label="请求体"
              value={
                <pre
                  data-testid="detail-request-body"
                  className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs"
                >
                  {formatJsonPayloadSafely(operationQuery.data.request_body)}
                </pre>
              }
            />
            <DetailRow
              label="User-Agent"
              value={
                <pre className="whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs">
                  {operationQuery.data.user_agent || '-'}
                </pre>
              }
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
