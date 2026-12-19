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
import { listOpsLoginLogs } from '../api/logs';
import { LogDetailDialog } from '../components/LogDetailDialog';
import type { LoginActionValue, LoginLogListQuery, OpsId } from '../types';

type ActionFilterValue = 'all' | LoginActionValue;
type StatusFilterValue = 'all' | '1' | '0';

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

interface LoginLogsPagePersistedState {
  readonly usernameInput: string;
  readonly clientIpInput: string;
  readonly requestIdInput: string;
  readonly actionInput: ActionFilterValue;
  readonly statusInput: StatusFilterValue;
  readonly startTimeInput: string;
  readonly endTimeInput: string;
  readonly startTimeIso?: string;
  readonly endTimeIso?: string;
  readonly startBadInput: boolean;
  readonly endBadInput: boolean;
  readonly appliedQuery: LoginLogListQuery;
}

function createInitialLoginLogsState(): LoginLogsPagePersistedState {
  return {
    usernameInput: '',
    clientIpInput: '',
    requestIdInput: '',
    actionInput: 'all',
    statusInput: 'all',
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

/** 登录审计日志只读查询页（会话内保留筛选草稿/具体时间范围/分页、可清除下拉、快捷日期范围与只读详情弹窗）。 */
export function LoginLogsPage() {
  const { t } = useTranslation(['ops', 'common']);
  const { hasPermission } = useAuth();
  const canView = hasPermission('ops:login-log:view');
  const [pageState, setPageState] = useTabPageState(
    '/ops/login-logs',
    createInitialLoginLogsState
  );
  const [rangeError, setRangeError] = useState<string | null>(null);
  const dateRangeRef = useRef<DateRangeFilterHandle | null>(null);
  const [detailLogId, setDetailLogId] = useState<OpsId | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const actionFilterItems = useMemo<Record<ActionFilterValue, string>>(
    () => ({
      all: t('ops:loginLogs.filters.allActions'),
      login: t('ops:loginLogs.filters.login'),
      logout: t('ops:loginLogs.filters.logout'),
    }),
    [t]
  );

  const statusFilterItems = useMemo<Record<StatusFilterValue, string>>(
    () => ({
      all: t('ops:loginLogs.filters.allStatus'),
      '1': t('ops:loginLogs.filters.success'),
      '0': t('ops:loginLogs.filters.failed'),
    }),
    [t]
  );

  const listQueryKey = ['ops', 'login-logs', pageState.appliedQuery] as const;

  const listQuery = useQuery({
    queryKey: listQueryKey,
    queryFn: ({ signal }) => listOpsLoginLogs(pageState.appliedQuery, signal),
    placeholderData: (previousData) => previousData,
  });

  const handleManualRefresh = useManualRefetch(listQuery.refetch, {
    queryKey: listQueryKey,
    id: 'refresh-login-logs',
    successMessage: t('ops:loginLogs.table.refreshed'),
    errorMessage: t('ops:loginLogs.table.refreshFailed'),
  });

  useRestoreTabScroll('/ops/login-logs', !listQuery.isPending);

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
        client_ip: prev.clientIpInput.trim() || undefined,
        request_id: prev.requestIdInput.trim() || undefined,
        action: prev.actionInput === 'all' ? undefined : prev.actionInput,
        status: prev.statusInput === 'all' ? undefined : prev.statusInput,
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
    setPageState(createInitialLoginLogsState());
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
              aria-label={t('ops:loginLogs.filters.usernameAria')}
              placeholder={t('ops:loginLogs.filters.usernamePlaceholder')}
              clearLabel={t('ops:loginLogs.filters.clearUsername')}
              wrapperClassName="w-44"
              value={pageState.usernameInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, usernameInput: e.target.value }))
              }
            />

            <ClearableInput
              aria-label={t('ops:loginLogs.filters.clientIpAria')}
              placeholder={t('ops:loginLogs.filters.clientIpPlaceholder')}
              clearLabel={t('ops:loginLogs.filters.clearClientIp')}
              wrapperClassName="w-36"
              value={pageState.clientIpInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, clientIpInput: e.target.value }))
              }
            />

            <ClearableSelect
              hasValue={pageState.actionInput !== 'all'}
              clearLabel={t('ops:loginLogs.filters.clearAction')}
              onClear={() => setPageState((prev) => ({ ...prev, actionInput: 'all' }))}
            >
              <Select
                value={pageState.actionInput}
                items={actionFilterItems}
                onValueChange={(value) =>
                  setPageState((prev) => ({
                    ...prev,
                    actionInput: (value ?? 'all') as ActionFilterValue,
                  }))
                }
              >
                <SelectTrigger aria-label={t('ops:loginLogs.filters.actionAria')} className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{actionFilterItems.all}</SelectItem>
                  <SelectItem value="login">{actionFilterItems.login}</SelectItem>
                  <SelectItem value="logout">{actionFilterItems.logout}</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>

            <ClearableSelect
              hasValue={pageState.statusInput !== 'all'}
              clearLabel={t('ops:loginLogs.filters.clearStatus')}
              onClear={() => setPageState((prev) => ({ ...prev, statusInput: 'all' }))}
            >
              <Select
                value={pageState.statusInput}
                items={statusFilterItems}
                onValueChange={(value) =>
                  setPageState((prev) => ({
                    ...prev,
                    statusInput: (value ?? 'all') as StatusFilterValue,
                  }))
                }
              >
                <SelectTrigger aria-label={t('ops:loginLogs.filters.statusAria')} className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{statusFilterItems.all}</SelectItem>
                  <SelectItem value="1">{statusFilterItems['1']}</SelectItem>
                  <SelectItem value="0">{statusFilterItems['0']}</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>

            <ClearableInput
              aria-label={t('ops:loginLogs.filters.requestIdAria')}
              placeholder="X-Request-Id"
              clearLabel={t('ops:loginLogs.filters.clearRequestId')}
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
              aria-label={t('ops:loginLogs.table.refreshAria')}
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
        loadingView={<LoadingView label={t('ops:loginLogs.table.loading')} />}
        errorView={
          <ErrorView
            title={t('ops:loginLogs.table.loadErrorTitle')}
            message={queryError instanceof Error ? queryError.message : t('common:states.errorMessage')}
            requestId={requestId}
            onRetry={() => {
              void listQuery.refetch();
            }}
          />
        }
        emptyView={
          <EmptyView
            title={t('ops:loginLogs.table.emptyTitle')}
            description={t('ops:loginLogs.table.emptyDescription')}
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
              <TableHead>{t('ops:loginLogs.table.user')}</TableHead>
              <TableHead className="w-24">{t('ops:loginLogs.table.action')}</TableHead>
              <TableHead className="w-24">{t('ops:loginLogs.table.result')}</TableHead>
              <TableHead>{t('ops:loginLogs.table.reason')}</TableHead>
              <TableHead>{t('ops:loginLogs.table.clientIp')}</TableHead>
              <TableHead>{t('ops:loginLogs.table.time')}</TableHead>
              {canView ? (
                <TableHead className="w-20 text-right">{t('ops:loginLogs.table.actions')}</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={String(item.id)}>
                <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                  {String(item.id)}
                </TableCell>
                <TableCell>
                  <div className="font-medium">{item.username || '—'}</div>
                  {item.nickname ? (
                    <div className="text-xs text-muted-foreground">{item.nickname}</div>
                  ) : null}
                </TableCell>
                <TableCell>
                  {item.action === 'logout'
                    ? t('ops:loginLogs.filters.logout')
                    : t('ops:loginLogs.filters.login')}
                </TableCell>
                <TableCell>
                  <Badge variant={item.status === 1 ? 'default' : 'destructive'}>
                    {item.status === 1
                      ? t('ops:loginLogs.filters.success')
                      : t('ops:loginLogs.filters.failed')}
                  </Badge>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {item.reason || '—'}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {item.client_ip || '—'}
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
                      {t('ops:loginLogs.table.detailButton')}
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DataTableCard>

      <LogDetailDialog
        mode="login"
        logId={detailLogId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
      />
    </div>
  );
}
