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
  // datetime-local 输出形如 YYYY-MM-DDTHH:mm，补齐秒数后按后端约定的 Y-m-d H:i:s 提交
  const normalized = trimmed.replace('T', ' ');
  return normalized.length === 16 ? `${normalized}:00` : normalized;
}

/** 登录审计日志只读查询页（无多余卡片标题、紧凑查询工具栏、标准分页与只读详情弹窗）。 */
export function LoginLogsPage() {
  const [usernameInput, setUsernameInput] = useState('');
  const [clientIpInput, setClientIpInput] = useState('');
  const [requestIdInput, setRequestIdInput] = useState('');
  const [actionInput, setActionInput] = useState<ActionFilterValue>('all');
  const [statusInput, setStatusInput] = useState<StatusFilterValue>('all');
  const [startTimeInput, setStartTimeInput] = useState('');
  const [endTimeInput, setEndTimeInput] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);

  const [appliedQuery, setAppliedQuery] = useState<LoginLogListQuery>({
    page: 1,
    page_size: PAGE_SIZE,
    sort_by: 'created_at',
    sort_dir: 'desc',
  });

  const [detailLogId, setDetailLogId] = useState<OpsId | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const listQuery = useQuery({
    queryKey: ['ops', 'login-logs', appliedQuery],
    queryFn: ({ signal }) => listOpsLoginLogs(appliedQuery, signal),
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
      client_ip: clientIpInput.trim() || undefined,
      request_id: requestIdInput.trim() || undefined,
      action: actionInput === 'all' ? undefined : actionInput,
      status: statusInput === 'all' ? undefined : statusInput,
      start_time: startTime,
      end_time: endTime,
      sort_by: 'created_at',
      sort_dir: 'desc',
    });
  };

  const handleReset = () => {
    setUsernameInput('');
    setClientIpInput('');
    setRequestIdInput('');
    setActionInput('all');
    setStatusInput('all');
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
            <div className="relative w-44">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="用户名"
                placeholder="用户名"
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value)}
                className="pl-8"
              />
            </div>

            <Input
              aria-label="客户端 IP"
              placeholder="客户端 IP"
              value={clientIpInput}
              onChange={(e) => setClientIpInput(e.target.value)}
              className="w-36"
            />

            <Select
              value={actionInput}
              items={ACTION_FILTER_ITEMS}
              onValueChange={(value) => setActionInput((value ?? 'all') as ActionFilterValue)}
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

            <Select
              value={statusInput}
              items={STATUS_FILTER_ITEMS}
              onValueChange={(value) => setStatusInput((value ?? 'all') as StatusFilterValue)}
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
            <LoadingView label="正在加载登录日志..." />
          ) : listQuery.isError ? (
            <ErrorView
              title="加载登录日志失败"
              message={queryError instanceof Error ? queryError.message : '请稍后重试'}
              requestId={requestId}
              onRetry={() => {
                void listQuery.refetch();
              }}
            />
          ) : items.length === 0 ? (
            <EmptyView title="暂无登录日志" description="当前筛选条件下没有匹配的认证记录。" />
          ) : (
            <>
              <div className="overflow-x-auto rounded-md border">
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
                      <TableHead className="w-20 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <TableRow key={String(item.id)}>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {String(item.id)}
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{item.username || '-'}</div>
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
                          {item.reason || '-'}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{item.client_ip || '-'}</TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatDateTime(item.created_at)}
                        </TableCell>
                        <TableCell className="text-right">
                          <PermissionGuard code="ops:login-log:view">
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
        mode="login"
        logId={detailLogId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
      />
    </div>
  );
}
