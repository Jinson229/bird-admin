import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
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
import { resolveAuditActionLabel } from '../auditActionLabel';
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
  const { t } = useTranslation(['ops', 'common']);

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
          <DialogTitle>
            {mode === 'login'
              ? t('ops:detailDialog.loginTitle')
              : t('ops:detailDialog.operationTitle')}
          </DialogTitle>
          <DialogDescription>
            {logId !== null ? t('ops:detailDialog.recordId', { id: String(logId) }) : ''}
          </DialogDescription>
        </DialogHeader>

        {activeQuery.isPending ? (
          <LoadingView label={t('ops:detailDialog.loading')} />
        ) : activeQuery.isError ? (
          <ErrorView
            title={t('ops:detailDialog.loadErrorTitle')}
            message={errorObj instanceof Error ? errorObj.message : t('common:states.errorMessage')}
            requestId={errorRequestId}
            onRetry={() => {
              void activeQuery.refetch();
            }}
          />
        ) : mode === 'login' && loginQuery.data ? (
          <div className="space-y-1">
            <DetailRow label={t('ops:detailDialog.username')} value={loginQuery.data.username || '-'} />
            <DetailRow label={t('ops:detailDialog.nickname')} value={loginQuery.data.nickname ?? '-'} />
            <DetailRow
              label={t('ops:detailDialog.action')}
              value={
                loginQuery.data.action === 'logout'
                  ? t('ops:loginLogs.filters.logout')
                  : t('ops:loginLogs.filters.login')
              }
            />
            <DetailRow
              label={t('ops:detailDialog.result')}
              value={
                <Badge variant={loginQuery.data.status === 1 ? 'default' : 'destructive'}>
                  {loginQuery.data.status === 1
                    ? t('ops:loginLogs.filters.success')
                    : t('ops:loginLogs.filters.failed')}
                </Badge>
              }
            />
            <DetailRow label={t('ops:detailDialog.reason')} value={loginQuery.data.reason || '-'} />
            <DetailRow label={t('ops:detailDialog.clientIp')} value={loginQuery.data.client_ip || '-'} />
            <DetailRow
              label="X-Request-Id"
              value={<code className="text-xs">{loginQuery.data.request_id ?? '-'}</code>}
            />
            <DetailRow
              label={t('ops:detailDialog.createdAt')}
              value={formatDateTime(loginQuery.data.created_at)}
            />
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
              label={t('ops:detailDialog.actionLabel')}
              value={resolveAuditActionLabel(
                operationQuery.data.action_label,
                operationQuery.data.route_name
              )}
            />
            <DetailRow
              label={t('ops:detailDialog.operator')}
              value={
                operationQuery.data.nickname
                  ? `${operationQuery.data.username} (${operationQuery.data.nickname})`
                  : operationQuery.data.username || '-'
              }
            />
            <DetailRow
              label={t('ops:detailDialog.endpoint')}
              value={
                <span className="font-mono text-xs">
                  {operationQuery.data.method} {operationQuery.data.path}
                </span>
              }
            />
            <DetailRow
              label={t('ops:detailDialog.routeName')}
              value={operationQuery.data.route_name ?? '-'}
            />
            <DetailRow
              label={t('ops:detailDialog.permissionCode')}
              value={operationQuery.data.permission_code ?? '-'}
            />
            <DetailRow
              label={t('ops:detailDialog.responseStatus')}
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
            <DetailRow
              label={t('ops:detailDialog.errorMessage')}
              value={operationQuery.data.error_message || '-'}
            />
            <DetailRow
              label={t('ops:detailDialog.clientIp')}
              value={operationQuery.data.client_ip || '-'}
            />
            <DetailRow
              label="X-Request-Id"
              value={<code className="text-xs">{operationQuery.data.request_id ?? '-'}</code>}
            />
            <DetailRow
              label={t('ops:detailDialog.createdAt')}
              value={formatDateTime(operationQuery.data.created_at)}
            />
            <DetailRow
              label={t('ops:detailDialog.requestQuery')}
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
              label={t('ops:detailDialog.requestBody')}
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
