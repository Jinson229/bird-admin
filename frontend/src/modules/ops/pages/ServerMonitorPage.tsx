import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ErrorView, LoadingView } from '@/common/components/StateViews';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
import { useRestoreTabScroll } from '@/common/navigation/TabsProvider';
import { formatDateTime } from '@/common/utils/dateTime';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getOpsServerStatus } from '../api/server';
import type { DependencyProbeStatus } from '../types';

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return '-';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value.toFixed(1)} ${units[unitIdx]}`;
}

function formatDurationSeconds(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${secs}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${secs}s`;
  }
  return `${secs}s`;
}

function MetricRow({ label, value }: { readonly label: string; readonly value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border/60 py-2 text-sm last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono text-foreground">{value}</span>
    </div>
  );
}

function DependencyCard({
  name,
  probe,
}: {
  readonly name: string;
  readonly probe: DependencyProbeStatus;
}) {
  const { t } = useTranslation('ops');
  const isOk = probe.status === 'ok';
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-base font-medium">{name}</CardTitle>
        <Badge variant={isOk ? 'default' : 'destructive'}>
          {isOk ? t('server.statusOk') : t('server.statusError')}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-1">
        <MetricRow label={t('server.connectivity')} value={probe.status} />
        <MetricRow
          label={t('server.latency')}
          value={probe.latency_ms !== null ? `${probe.latency_ms} ms` : '-'}
        />
        <MetricRow label={t('server.version')} value={probe.version ?? '-'} />
      </CardContent>
    </Card>
  );
}

/** 服务运行态只读监控页：区分当前 Worker 进程指标、宿主机磁盘容量与 MySQL/Redis 实时探活。 */
export function ServerMonitorPage() {
  const { t } = useTranslation(['ops', 'common']);
  const monitorQueryKey = ['ops', 'server-monitor'] as const;

  const monitorQuery = useQuery({
    queryKey: monitorQueryKey,
    queryFn: ({ signal }) => getOpsServerStatus(signal),
  });

  const handleManualRefresh = useManualRefetch(monitorQuery.refetch, {
    queryKey: monitorQueryKey,
    id: 'refresh-server-monitor',
    successMessage: t('ops:server.refreshed'),
    errorMessage: t('ops:server.refreshFailed'),
  });

  useRestoreTabScroll('/ops/server', !monitorQuery.isPending);

  const errorObj = monitorQuery.error;
  const requestId = errorObj instanceof ApiError ? errorObj.requestId : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={monitorQuery.isFetching}
          onClick={() => void handleManualRefresh()}
        >
          <RefreshCw className={`mr-1.5 size-4 ${monitorQuery.isFetching ? 'animate-spin' : ''}`} />
          {t('ops:server.refresh')}
        </Button>
      </div>

      {monitorQuery.isPending ? (
        <LoadingView label={t('ops:server.loading')} />
      ) : monitorQuery.isError ? (
        <ErrorView
          title={t('ops:server.loadErrorTitle')}
          message={errorObj instanceof Error ? errorObj.message : t('common:states.errorMessage')}
          requestId={requestId}
          onRetry={() => {
            void monitorQuery.refetch();
          }}
        />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <DependencyCard name="MySQL" probe={monitorQuery.data.dependencies.mysql} />
            <DependencyCard name="Redis" probe={monitorQuery.data.dependencies.redis} />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-medium">
                  {t('ops:server.workerCardTitle')}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                <MetricRow label={t('ops:server.phpVersion')} value={monitorQuery.data.runtime.php_version} />
                <MetricRow label={t('ops:server.sapi')} value={monitorQuery.data.runtime.sapi} />
                <MetricRow label={t('ops:server.os')} value={monitorQuery.data.runtime.os} />
                <MetricRow label={t('ops:server.timezone')} value={monitorQuery.data.runtime.timezone} />
                <MetricRow
                  label={t('ops:server.serverTime')}
                  value={formatDateTime(
                    monitorQuery.data.runtime.server_time,
                    '—',
                    monitorQuery.data.runtime.timezone
                  )}
                />
                <MetricRow
                  label={t('ops:server.memoryCurrent')}
                  value={formatBytes(monitorQuery.data.runtime.worker_memory_bytes)}
                />
                <MetricRow
                  label={t('ops:server.memoryPeak')}
                  value={formatBytes(monitorQuery.data.runtime.worker_peak_memory_bytes)}
                />
                <MetricRow
                  label={t('ops:server.memoryLimit')}
                  value={monitorQuery.data.runtime.memory_limit || '-'}
                />
                <MetricRow
                  label={t('ops:server.uptime')}
                  value={formatDurationSeconds(monitorQuery.data.runtime.worker_uptime_seconds)}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-medium">
                  {t('ops:server.diskCardTitle')}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                <MetricRow label={t('ops:server.diskTotal')} value={formatBytes(monitorQuery.data.disk.total_bytes)} />
                <MetricRow label={t('ops:server.diskUsed')} value={formatBytes(monitorQuery.data.disk.used_bytes)} />
                <MetricRow label={t('ops:server.diskFree')} value={formatBytes(monitorQuery.data.disk.free_bytes)} />
                <MetricRow
                  label={t('ops:server.diskUsage')}
                  value={
                    monitorQuery.data.disk.usage_percent !== null
                      ? `${monitorQuery.data.disk.usage_percent}%`
                      : '-'
                  }
                />
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
