import { useQuery } from '@tanstack/react-query';
import { Eye, RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { ApiError } from '@/common/http/errors';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination';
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

const PAGE_SIZE = 20;

function formatDateTime(value: string | null): string {
  if (!value) {
    return '-';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

function normalizeDateTimeLocalInput(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
  const normalized = trimmed.replace('T', ' ');
  return normalized.length === 16 ? `${normalized}:00` : normalized;
}

/** 操作审计日志只读查询页（无多余卡片标题、紧凑筛选栏、标准分页与脱敏详情弹窗）。 */
export function OperationLogsPage() {
  const [usernameInput, setUsernameInput] = useState('');
  const [methodInput, setMethodInput] = useState<MethodFilterValue>('all');
  const [pathInput, setPathInput] = useState('');
  const [httpStatusInput, setHttpStatusInput] = useState('');
  const [requestIdInput, setRequestIdInput] = useState('');
  const [startTimeInput, setStartTimeInput] = useState('');
  const [endTimeInput, setEndTimeInput] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);

  const [appliedQuery, setAppliedQuery] = useState<OperationLogListQuery>({
    page: 1,
    page_size: PAGE_SIZE,
    sort_by: 'created_at',
    sort_dir: 'desc',
  });

  const [detailLogId, setDetailLogId] = useState<OpsId | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const listQuery = useQuery({
    queryKey: ['ops', 'operation-logs', appliedQuery],
    queryFn: ({ signal }) => listOpsOperationLogs(appliedQuery, signal),
    placeholderData: (previousData) => previousData,
  });

  const handleSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const startTime = normalizeDateTimeLocalInput(startTimeInput);
    const endTime = normalizeDateTimeLocalInput(endTimeInput);
    if (startTime && endTime && startTime > endTime) {
      setRangeError('结束时间不能早于开始时间');
      return;
    }
    setRangeError(null);
    setAppliedQuery({
      page: 1,
      page_size: PAGE_SIZE,
      username: usernameInput.trim() || undefined,
      method: methodInput === 'all' ? undefined : methodInput,
      path: pathInput.trim() || undefined,
      http_status: httpStatusInput.trim() || undefined,
      request_id: requestIdInput.trim() || undefined,
      start_time: startTime,
      end_time: endTime,
      sort_by: 'created_at',
      sort_dir: 'desc',
    });
  };

  const handleReset = () => {
    setUsernameInput('');
    setMethodInput('all');
    setPathInput('');
    setHttpStatusInput('');
    setRequestIdInput('');
    setStartTimeInput('');
    setEndTimeInput('');
    setRangeError(null);
    setAppliedQuery({
      page: 1,
      page_size: PAGE_SIZE,
      sort_by: 'created_at',
      sort_dir: 'desc',
    });
  };

  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / appliedQuery.page_size));
  const currentPage = appliedQuery.page;
  const queryError = listQuery.error;
  const requestId = queryError instanceof ApiError ? queryError.requestId : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-4 pt-6">
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
            <div className="relative w-40">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="操作人"
                placeholder="操作人用户名"
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value)}
                className="pl-8"
              />
            </div>

            <Select
              value={methodInput}
              items={METHOD_FILTER_ITEMS}
              onValueChange={(value) => setMethodInput((value ?? 'all') as MethodFilterValue)}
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

            <Input
              aria-label="请求路径"
              placeholder="请求路径"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              className="w-44"
            />

            <Input
              aria-label="HTTP 状态码"
              placeholder="状态码"
              value={httpStatusInput}
              onChange={(e) => setHttpStatusInput(e.target.value)}
              className="w-24"
            />

            <Input
              aria-label="链路 ID"
              placeholder="X-Request-Id"
              value={requestIdInput}
              onChange={(e) => setRequestIdInput(e.target.value)}
              className="w-40"
            />

            <Input
              aria-label="开始时间"
              type="datetime-local"
              value={startTimeInput}
              onChange={(e) => setStartTimeInput(e.target.value)}
              className="w-44"
            />

            <Input
              aria-label="结束时间"
              type="datetime-local"
              value={endTimeInput}
              onChange={(e) => setEndTimeInput(e.target.value)}
              className="w-44"
            />

            <Button type="submit" variant="secondary">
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
              onClick={() => {
                void listQuery.refetch();
              }}
            >
              <RefreshCw className={`size-4 ${listQuery.isFetching ? 'animate-spin' : ''}`} />
            </Button>
          </form>

          {rangeError ? (
            <p role="alert" className="text-xs text-destructive">
              {rangeError}
            </p>
          ) : null}

          {listQuery.isPending ? (
            <LoadingView label="正在加载操作日志..." />
          ) : listQuery.isError ? (
            <ErrorView
              title="加载操作日志失败"
              message={queryError instanceof Error ? queryError.message : '请稍后重试'}
              requestId={requestId}
              onRetry={() => {
                void listQuery.refetch();
              }}
            />
          ) : items.length === 0 ? (
            <EmptyView title="暂无操作日志" description="当前筛选条件下没有匹配的操作记录。" />
          ) : (
            <>
              <div className="overflow-x-auto rounded-md border">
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
                      <TableHead className="w-20 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <TableRow key={String(item.id)}>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {String(item.id)}
                        </TableCell>
                        <TableCell className="font-medium">
                          {item.action_label || item.route_name || '-'}
                        </TableCell>
                        <TableCell>
                          <div>{item.username || '-'}</div>
                          {item.nickname ? (
                            <div className="text-xs text-muted-foreground">{item.nickname}</div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5 font-mono text-xs">
                            <Badge variant="outline">{item.method}</Badge>
                            <span className="max-w-xs truncate">{item.path}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={item.http_status >= 400 ? 'destructive' : 'default'}>
                            {item.http_status}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {item.duration_ms} ms
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatDateTime(item.created_at)}
                        </TableCell>
                        <TableCell className="text-right">
                          <PermissionGuard code="ops:operation-log:view">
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
                          </PermissionGuard>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                <span>
                  共 {total} 条，第 {currentPage} / {totalPages} 页
                </span>
                <Pagination className="mx-0 w-auto">
                  <PaginationContent>
                    <PaginationItem>
                      <PaginationPrevious
                        href="#"
                        aria-disabled={currentPage <= 1}
                        className={currentPage <= 1 ? 'pointer-events-none opacity-50' : undefined}
                        onClick={(e) => {
                          e.preventDefault();
                          if (currentPage > 1) {
                            setAppliedQuery((prev) => ({ ...prev, page: prev.page - 1 }));
                          }
                        }}
                      />
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationLink href="#" isActive onClick={(e) => e.preventDefault()}>
                        {currentPage}
                      </PaginationLink>
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationNext
                        href="#"
                        aria-disabled={currentPage >= totalPages}
                        className={
                          currentPage >= totalPages ? 'pointer-events-none opacity-50' : undefined
                        }
                        onClick={(e) => {
                          e.preventDefault();
                          if (currentPage < totalPages) {
                            setAppliedQuery((prev) => ({ ...prev, page: prev.page + 1 }));
                          }
                        }}
                      />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <LogDetailDialog
        mode="operation"
        logId={detailLogId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
      />
    </div>
  );
}
