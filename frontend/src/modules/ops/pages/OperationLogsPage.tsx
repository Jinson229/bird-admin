import { useQuery } from '@tanstack/react-query';
import { Eye, RefreshCw, Search } from 'lucide-react';
import { useRef, useState } from 'react';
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
import { LogDetailDialog } from '../components/LogDetailDialog';
import type { OperationLogListQuery, OperationMethodValue, OpsId } from '../types';

type MethodFilterValue = 'all' | OperationMethodValue;

const METHOD_FILTER_ITEMS: Record<MethodFilterValue, string> = {
  all: '全部方法',
  POST: 'POST',
  PUT: 'PUT',
  PATCH: 'PATCH',
  DELETE: 'DELETE',
  GET: 'GET',
};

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

/** 操作审计日志只读查询页（会话内保留筛选草稿/具体时间范围/分页、可清除下拉、快捷日期范围与脱敏详情弹窗）。 */
export function OperationLogsPage() {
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

  const listQueryKey = ['ops', 'operation-logs', pageState.appliedQuery] as const;

  const listQuery = useQuery({
    queryKey: listQueryKey,
    queryFn: ({ signal }) => listOpsOperationLogs(pageState.appliedQuery, signal),
    placeholderData: (previousData) => previousData,
  });

  const handleManualRefresh = useManualRefetch(listQuery.refetch, {
    queryKey: listQueryKey,
    id: 'refresh-operation-logs',
    successMessage: '操作日志已刷新',
    errorMessage: '刷新操作日志失败',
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
              aria-label="操作人"
              placeholder="操作人用户名"
              clearLabel="清除操作人筛选"
              wrapperClassName="w-40"
              value={pageState.usernameInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, usernameInput: e.target.value }))
              }
            />

            <ClearableSelect
              hasValue={pageState.methodInput !== 'all'}
              clearLabel="清除请求方法筛选"
              onClear={() => setPageState((prev) => ({ ...prev, methodInput: 'all' }))}
            >
              <Select
                value={pageState.methodInput}
                items={METHOD_FILTER_ITEMS}
                onValueChange={(value) =>
                  setPageState((prev) => ({
                    ...prev,
                    methodInput: (value ?? 'all') as MethodFilterValue,
                  }))
                }
              >
                <SelectTrigger aria-label="请求方法筛选" className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部方法</SelectItem>
                  <SelectItem value="POST">POST</SelectItem>
                  <SelectItem value="PUT">PUT</SelectItem>
                  <SelectItem value="PATCH">PATCH</SelectItem>
                  <SelectItem value="DELETE">DELETE</SelectItem>
                  <SelectItem value="GET">GET</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>

            <ClearableInput
              aria-label="请求路径"
              placeholder="请求路径"
              clearLabel="清除请求路径筛选"
              wrapperClassName="w-44"
              value={pageState.pathInput}
              onChange={(e) => setPageState((prev) => ({ ...prev, pathInput: e.target.value }))}
            />

            <ClearableInput
              aria-label="HTTP 状态码"
              placeholder="状态码"
              clearLabel="清除状态码筛选"
              wrapperClassName="w-24"
              value={pageState.httpStatusInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, httpStatusInput: e.target.value }))
              }
            />

            <ClearableInput
              aria-label="链路 ID"
              placeholder="X-Request-Id"
              clearLabel="清除链路 ID 筛选"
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
              查询
            </Button>
            <Button type="button" variant="outline" onClick={handleReset}>
              重置
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="刷新列表"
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
        loadingView={<LoadingView label="正在加载操作日志..." />}
        errorView={
          <ErrorView
            title="加载操作日志失败"
            message={queryError instanceof Error ? queryError.message : '请稍后重试'}
            requestId={requestId}
            onRetry={() => {
              void listQuery.refetch();
            }}
          />
        }
        emptyView={
          <EmptyView title="暂无操作日志" description="当前筛选条件下没有匹配的操作记录。" />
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
                      <TableHead>操作</TableHead>
                      <TableHead>操作人</TableHead>
                      <TableHead>接口</TableHead>
                      <TableHead className="w-24">状态</TableHead>
                      <TableHead className="w-24">耗时</TableHead>
                      <TableHead>时间</TableHead>
                      {canView ? (
                        <TableHead className="w-20 text-right">操作</TableHead>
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
                          {item.action_label || item.route_name || '—'}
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
                              详情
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
