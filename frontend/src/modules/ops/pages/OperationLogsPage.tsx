import { useQuery } from '@tanstack/react-query';
import { Eye, RefreshCw, Search } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/common/auth/AuthProvider';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { DataTableCard } from '@/common/components/DataTableCard';
import {
  DataTablePagination,
  DEFAULT_PAGE_SIZE,
} from '@/common/components/DataTablePagination';
import { DateRangeFilter, type DateRangeFilterHandle } from '@/common/components/DateRangeFilter';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
import { useRestoreTabScroll, useTabPageState } from '@/common/navigation/TabsProvider';
import { validateAndSerializeDateRange } from '@/common/utils/dateRange';
import { formatDateTime } from '@/common/utils/dateTime';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { listOpsOperationLogs } from '../api/logs';
import { resolveAuditActionLabel } from '../auditActionLabel';
import { LogDetailDialog } from '../components/LogDetailDialog';
import type { OperationLogListQuery, OperationMethodValue, OpsId } from '../types';

type MethodFilterValue = 'all' | OperationMethodValue;

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

interface OperationLogsPagePersistedState {
  readonly usernameInput: string;
  readonly methodInput: MethodFilterValue;
  readonly pathInput: string;
  readonly httpStatusInput: string;
  readonly requestIdInput: string;
  readonly startTimeInput: string;
  readonly endTimeInput: string;
  readonly startTimeIso?: string;
  readonly endTimeIso?: string;
  readonly startBadInput: boolean;
  readonly endBadInput: boolean;
  readonly appliedQuery: OperationLogListQuery;
}

function createInitialOperationLogsState(): OperationLogsPagePersistedState {
  return {
    usernameInput: '',
    methodInput: 'all',
    pathInput: '',
    httpStatusInput: '',
    requestIdInput: '',
    startTimeInput: '',
    endTimeInput: '',
    startTimeIso: undefined,
    endTimeIso: undefined,
    startBadInput: false,
    endBadInput: false,
    appliedQuery: {
      page: 1,
      page_size: PAGE_SIZE,
      sort_by: 'created_at',
      sort_dir: 'desc',
    },
  };
}

/** 操作审计日志只读查询页（会话内保留筛选草稿/具体时间范围/分页、可清除下拉、快捷日期范围、跨语言动作译文回退与脱敏详情弹窗）。 */
export function OperationLogsPage() {
  const { t } = useTranslation(['ops', 'common']);
  const { hasPermission } = useAuth();
  const canView = hasPermission('ops:operation-log:view');
  const [pageState, setPageState] = useTabPageState(
    '/ops/operation-logs',
    createInitialOperationLogsState
  );
  const [rangeError, setRangeError] = useState<string | null>(null);
  const dateRangeRef = useRef<DateRangeFilterHandle | null>(null);
  const [detailLogId, setDetailLogId] = useState<OpsId | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const methodFilterItems = useMemo<Record<MethodFilterValue, string>>(
    () => ({
      all: t('ops:operationLogs.filters.allMethods'),
      POST: 'POST',
      PUT: 'PUT',
      PATCH: 'PATCH',
      DELETE: 'DELETE',
      GET: 'GET',
    }),
    [t]
  );

  const listQueryKey = ['ops', 'operation-logs', pageState.appliedQuery] as const;

  const listQuery = useQuery({
    queryKey: listQueryKey,
    queryFn: ({ signal }) => listOpsOperationLogs(pageState.appliedQuery, signal),
    placeholderData: (previousData) => previousData,
  });

  const handleManualRefresh = useManualRefetch(listQuery.refetch, {
    queryKey: listQueryKey,
    id: 'refresh-operation-logs',
    successMessage: t('ops:operationLogs.table.refreshed'),
    errorMessage: t('ops:operationLogs.table.refreshFailed'),
  });

  useRestoreTabScroll('/ops/operation-logs', !listQuery.isPending);

  const handleSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const draft = dateRangeRef.current?.readDraft();
    const validation = validateAndSerializeDateRange({
      startInput: draft?.start ?? pageState.startTimeInput,
      endInput: draft?.end ?? pageState.endTimeInput,
      startIso: draft ? draft.startIso : pageState.startTimeIso,
      endIso: draft ? draft.endIso : pageState.endTimeIso,
      startBadInput: draft?.startBadInput ?? pageState.startBadInput,
      endBadInput: draft?.endBadInput ?? pageState.endBadInput,
    });
    if (!validation.ok) {
      if (draft) {
        setPageState((prev) => ({
          ...prev,
          startTimeInput: draft.start,
          endTimeInput: draft.end,
          startTimeIso: draft.startIso,
          endTimeIso: draft.endIso,
          startBadInput: draft.startBadInput,
          endBadInput: draft.endBadInput,
        }));
      }
      setRangeError(validation.error);
      return;
    }

    setRangeError(null);
    setPageState((prev) => ({
      ...prev,
      ...(draft
        ? {
            startTimeInput: draft.start,
            endTimeInput: draft.end,
            startTimeIso: draft.startIso,
            endTimeIso: draft.endIso,
            startBadInput: draft.startBadInput,
            endBadInput: draft.endBadInput,
          }
        : {}),
      appliedQuery: {
        page: 1,
        page_size: prev.appliedQuery.page_size,
        username: prev.usernameInput.trim() || undefined,
        method: prev.methodInput === 'all' ? undefined : prev.methodInput,
        path: prev.pathInput.trim() || undefined,
        http_status: prev.httpStatusInput.trim() || undefined,
        request_id: prev.requestIdInput.trim() || undefined,
        start_time: validation.startTime,
        end_time: validation.endTime,
        sort_by: 'created_at',
        sort_dir: 'desc',
      },
    }));
  };

  const handleReset = () => {
    dateRangeRef.current?.clear();
    setRangeError(null);
    setPageState(createInitialOperationLogsState());
  };

  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const currentPage = pageState.appliedQuery.page;
  const queryError = listQuery.error;
  const requestId = queryError instanceof ApiError ? queryError.requestId : null;

  return (
    <div className="space-y-4">
      <DataTableCard
        toolbar={
          <form noValidate onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
            <ClearableInput
              aria-label={t('ops:operationLogs.filters.operatorAria')}
              placeholder={t('ops:operationLogs.filters.operatorPlaceholder')}
              clearLabel={t('ops:operationLogs.filters.clearOperator')}
              wrapperClassName="w-40"
              value={pageState.usernameInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, usernameInput: e.target.value }))
              }
            />

            <ClearableSelect
              hasValue={pageState.methodInput !== 'all'}
              clearLabel={t('ops:operationLogs.filters.clearMethod')}
              onClear={() => setPageState((prev) => ({ ...prev, methodInput: 'all' }))}
            >
              <Select
                value={pageState.methodInput}
                items={methodFilterItems}
                onValueChange={(value) =>
                  setPageState((prev) => ({
                    ...prev,
                    methodInput: (value ?? 'all') as MethodFilterValue,
                  }))
                }
              >
                <SelectTrigger
                  aria-label={t('ops:operationLogs.filters.methodAria')}
                  className="w-28"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{methodFilterItems.all}</SelectItem>
                  <SelectItem value="POST">POST</SelectItem>
                  <SelectItem value="PUT">PUT</SelectItem>
                  <SelectItem value="PATCH">PATCH</SelectItem>
                  <SelectItem value="DELETE">DELETE</SelectItem>
                  <SelectItem value="GET">GET</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>

            <ClearableInput
              aria-label={t('ops:operationLogs.filters.pathAria')}
              placeholder={t('ops:operationLogs.filters.pathPlaceholder')}
              clearLabel={t('ops:operationLogs.filters.clearPath')}
              wrapperClassName="w-44"
              value={pageState.pathInput}
              onChange={(e) => setPageState((prev) => ({ ...prev, pathInput: e.target.value }))}
            />

            <ClearableInput
              aria-label={t('ops:operationLogs.filters.httpStatusAria')}
              placeholder={t('ops:operationLogs.filters.httpStatusPlaceholder')}
              clearLabel={t('ops:operationLogs.filters.clearHttpStatus')}
              wrapperClassName="w-24"
              value={pageState.httpStatusInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, httpStatusInput: e.target.value }))
              }
            />

            <ClearableInput
              aria-label={t('ops:operationLogs.filters.requestIdAria')}
              placeholder="X-Request-Id"
              clearLabel={t('ops:operationLogs.filters.clearRequestId')}
              wrapperClassName="w-40"
              value={pageState.requestIdInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, requestIdInput: e.target.value }))
              }
            />

            <DateRangeFilter
              ref={dateRangeRef}
              startValue={pageState.startTimeInput}
              endValue={pageState.endTimeInput}
              startIso={pageState.startTimeIso}
              endIso={pageState.endTimeIso}
              startBadInput={pageState.startBadInput}
              endBadInput={pageState.endBadInput}
              onChange={(next) => {
                setRangeError(null);
                setPageState((prev) => ({
                  ...prev,
                  startTimeInput: next.start,
                  endTimeInput: next.end,
                  startTimeIso: next.startIso,
                  endTimeIso: next.endIso,
                  startBadInput: next.startBadInput,
                  endBadInput: next.endBadInput,
                }));
              }}
            />

            <Button type="submit" variant="secondary">
              <Search aria-hidden="true" />
              {t('common:actions.search')}
            </Button>
            <Button type="button" variant="outline" onClick={handleReset}>
              {t('common:actions.reset')}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('ops:operationLogs.table.refreshAria')}
              className="ml-auto"
              disabled={listQuery.isFetching}
              onClick={() => void handleManualRefresh()}
            >
              <RefreshCw className={`size-4 ${listQuery.isFetching ? 'animate-spin' : ''}`} />
            </Button>
          </form>
        }
        alert={
          rangeError ? (
            <p role="alert" className="text-xs text-destructive">
              {rangeError}
            </p>
          ) : null
        }
        isPending={listQuery.isPending}
        isError={listQuery.isError}
        isEmpty={items.length === 0}
        loadingView={<LoadingView label={t('ops:operationLogs.table.loading')} />}
        errorView={
          <ErrorView
            title={t('ops:operationLogs.table.loadErrorTitle')}
            message={queryError instanceof Error ? queryError.message : t('common:states.errorMessage')}
            requestId={requestId}
            onRetry={() => {
              void listQuery.refetch();
            }}
          />
        }
        emptyView={
          <EmptyView
            title={t('ops:operationLogs.table.emptyTitle')}
            description={t('ops:operationLogs.table.emptyDescription')}
          />
        }
        pagination={
          <DataTablePagination
            page={currentPage}
            pageSize={pageState.appliedQuery.page_size}
            total={total}
            onPageChange={(nextPage) =>
              setPageState((prev) => ({
                ...prev,
                appliedQuery: { ...prev.appliedQuery, page: nextPage },
              }))
            }
            onPageSizeChange={(nextPageSize) =>
              setPageState((prev) => ({
                ...prev,
                appliedQuery: { ...prev.appliedQuery, page: 1, page_size: nextPageSize },
              }))
            }
          />
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-20">ID</TableHead>
              <TableHead>{t('ops:operationLogs.table.operation')}</TableHead>
              <TableHead>{t('ops:operationLogs.table.operator')}</TableHead>
              <TableHead>{t('ops:operationLogs.table.endpoint')}</TableHead>
              <TableHead className="w-24">{t('ops:operationLogs.table.status')}</TableHead>
              <TableHead className="w-24">{t('ops:operationLogs.table.duration')}</TableHead>
              <TableHead>{t('ops:operationLogs.table.time')}</TableHead>
              {canView ? (
                <TableHead className="w-20 text-right">
                  {t('ops:operationLogs.table.actions')}
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={String(item.id)}>
                <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                  {String(item.id)}
                </TableCell>
                <TableCell className="font-medium">
                  {resolveAuditActionLabel(item.action_label, item.route_name)}
                </TableCell>
                <TableCell>
                  <div>{item.username || '—'}</div>
                  {item.nickname ? (
                    <div className="text-xs text-muted-foreground">{item.nickname}</div>
                  ) : null}
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-1.5 font-mono text-xs tabular-nums">
                    <Badge variant="outline">{item.method}</Badge>
                    <span className="max-w-xs truncate">{item.path}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant={item.http_status >= 400 ? 'destructive' : 'default'}>
                    {item.http_status}
                  </Badge>
                </TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                  {item.duration_ms} ms
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {formatDateTime(item.created_at)}
                </TableCell>
                {canView ? (
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setDetailLogId(item.id);
                        setDetailOpen(true);
                      }}
                    >
                      <Eye className="mr-1 size-3.5" />
                      {t('ops:operationLogs.table.detailButton')}
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DataTableCard>

      <LogDetailDialog
        mode="operation"
        logId={detailLogId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
      />
    </div>
  );
}
