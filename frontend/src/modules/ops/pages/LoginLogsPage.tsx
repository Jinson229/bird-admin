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
import { listOpsLoginLogs } from '../api/logs';
import { LogDetailDialog } from '../components/LogDetailDialog';
import type { LoginActionValue, LoginLogListQuery, OpsId } from '../types';

type ActionFilterValue = 'all' | LoginActionValue;
type StatusFilterValue = 'all' | '1' | '0';

const ACTION_FILTER_ITEMS: Record<ActionFilterValue, string> = {
  all: '全部动作',
  login: '账号登录',
  logout: '退出登录',
};

const STATUS_FILTER_ITEMS: Record<StatusFilterValue, string> = {
  all: '全部结果',
  '1': '成功',
  '0': '失败',
};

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

  const listQueryKey = ['ops', 'login-logs', pageState.appliedQuery] as const;

  const listQuery = useQuery({
    queryKey: listQueryKey,
    queryFn: ({ signal }) => listOpsLoginLogs(pageState.appliedQuery, signal),
    placeholderData: (previousData) => previousData,
  });

  const handleManualRefresh = useManualRefetch(listQuery.refetch, {
    queryKey: listQueryKey,
    id: 'refresh-login-logs',
    successMessage: '登录日志已刷新',
    errorMessage: '刷新登录日志失败',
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
              aria-label="用户名"
              placeholder="用户名"
              clearLabel="清除用户名筛选"
              wrapperClassName="w-44"
              value={pageState.usernameInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, usernameInput: e.target.value }))
              }
            />

            <ClearableInput
              aria-label="客户端 IP"
              placeholder="客户端 IP"
              clearLabel="清除客户端 IP 筛选"
              wrapperClassName="w-36"
              value={pageState.clientIpInput}
              onChange={(e) =>
                setPageState((prev) => ({ ...prev, clientIpInput: e.target.value }))
              }
            />

            <ClearableSelect
              hasValue={pageState.actionInput !== 'all'}
              clearLabel="清除动作筛选"
              onClear={() => setPageState((prev) => ({ ...prev, actionInput: 'all' }))}
            >
              <Select
                value={pageState.actionInput}
                items={ACTION_FILTER_ITEMS}
                onValueChange={(value) =>
                  setPageState((prev) => ({
                    ...prev,
                    actionInput: (value ?? 'all') as ActionFilterValue,
                  }))
                }
              >
                <SelectTrigger aria-label="动作筛选" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部动作</SelectItem>
                  <SelectItem value="login">账号登录</SelectItem>
                  <SelectItem value="logout">退出登录</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>

            <ClearableSelect
              hasValue={pageState.statusInput !== 'all'}
              clearLabel="清除结果筛选"
              onClear={() => setPageState((prev) => ({ ...prev, statusInput: 'all' }))}
            >
              <Select
                value={pageState.statusInput}
                items={STATUS_FILTER_ITEMS}
                onValueChange={(value) =>
                  setPageState((prev) => ({
                    ...prev,
                    statusInput: (value ?? 'all') as StatusFilterValue,
                  }))
                }
              >
                <SelectTrigger aria-label="结果筛选" className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部结果</SelectItem>
                  <SelectItem value="1">成功</SelectItem>
                  <SelectItem value="0">失败</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>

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
        loadingView={<LoadingView label="正在加载登录日志..." />}
        errorView={
          <ErrorView
            title="加载登录日志失败"
            message={queryError instanceof Error ? queryError.message : '请稍后重试'}
            requestId={requestId}
            onRetry={() => {
              void listQuery.refetch();
            }}
          />
        }
        emptyView={
          <EmptyView title="暂无登录日志" description="当前筛选条件下没有匹配的认证记录。" />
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
                      <TableHead>用户</TableHead>
                      <TableHead className="w-24">动作</TableHead>
                      <TableHead className="w-24">结果</TableHead>
                      <TableHead>原因</TableHead>
                      <TableHead>客户端 IP</TableHead>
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
                        <TableCell>
                          <div className="font-medium">{item.username || '—'}</div>
                          {item.nickname ? (
                            <div className="text-xs text-muted-foreground">{item.nickname}</div>
                          ) : null}
                        </TableCell>
                        <TableCell>{item.action === 'logout' ? '退出登录' : '账号登录'}</TableCell>
                        <TableCell>
                          <Badge variant={item.status === 1 ? 'default' : 'destructive'}>
                            {item.status === 1 ? '成功' : '失败'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {item.reason || '—'}
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums">{item.client_ip || '—'}</TableCell>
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
        mode="login"
        logId={detailLogId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
      />
    </div>
  );
}
