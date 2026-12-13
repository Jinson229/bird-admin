import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useAuth } from '@/common/auth/AuthProvider';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
import { useRestoreTabScroll, useTabPageState } from '@/common/navigation/TabsProvider';
import { formatDateTime } from '@/common/utils/dateTime';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
import { listSystemDeptOptions } from '../api/depts';
import { listSystemRoleOptions } from '../api/roles';
import {
  deleteSystemUser,
  kickSystemUser,
  listSystemUsers,
  updateSystemUser,
} from '../api/users';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { ResetPasswordDialog } from '../components/ResetPasswordDialog';
import { UserFormDialog } from '../components/UserFormDialog';
import {
  flattenDeptTreeOptions,
  type SortDirection,
  type SystemUserRecord,
  type UserListQuery,
  type UserSortField,
} from '../types';

type StatusFilterValue = 'all' | '1' | '0';

const STATUS_FILTER_ITEMS: Record<StatusFilterValue, string> = {
  all: '全部状态',
  '1': '启用',
  '0': '禁用',
};

const SORT_FIELD_ITEMS: Record<UserSortField, string> = {
  id: '按 ID 排序',
  username: '按用户名排序',
  status: '按状态排序',
  last_login_at: '按最近登录排序',
  created_at: '按创建时间排序',
};

const SORT_DIR_ITEMS: Record<SortDirection, string> = {
  desc: '降序',
  asc: '升序',
};

type PendingConfirmAction =
  | { type: 'delete'; user: SystemUserRecord }
  | { type: 'kick'; user: SystemUserRecord }
  | { type: 'toggle-status'; user: SystemUserRecord; nextStatus: 0 | 1 };

function buildVisiblePages(current: number, totalPages: number): number[] {
  const start = Math.max(1, current - 2);
  const end = Math.min(totalPages, start + 4);
  const adjustedStart = Math.max(1, end - 4);
  const pages: number[] = [];
  for (let p = adjustedStart; p <= end; p += 1) {
    pages.push(p);
  }
  return pages;
}

interface UsersPagePersistedState {
  readonly usernameInput: string;
  readonly nicknameInput: string;
  readonly statusInput: StatusFilterValue;
  readonly deptFilterInput: string;
  readonly roleFilterInput: string;
  readonly query: UserListQuery;
}

function createInitialUsersPageState(): UsersPagePersistedState {
  return {
    usernameInput: '',
    nicknameInput: '',
    statusInput: 'all',
    deptFilterInput: 'all',
    roleFilterInput: 'all',
    query: {
      page: 1,
      page_size: 20,
      username: '',
      nickname: '',
      status: '',
      dept_id: '',
      role_id: '',
      sort_by: 'id',
      sort_dir: 'desc',
    },
  };
}

/**
 * 管理员账号管理页面（shadcn/ui Dashboard 范式）：
 * - 服务端列表通过 TanStack Query 绑定查询参数与 AbortSignal 消除筛选/翻页竞态；
 * - 筛选草稿、已应用查询、排序与分页按标签实例保存，离开返回自动恢复；
 * - 可选筛选（部门/角色/状态）提供独立一键清除入口，排序等必选项无清除入口。
 */
export function UsersPage() {
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();

  const [pageState, setPageState] = useTabPageState('/system/users', createInitialUsersPageState);
  const { usernameInput, nicknameInput, statusInput, deptFilterInput, roleFilterInput, query } =
    pageState;

  const setUsernameInput = (val: string) =>
    setPageState((prev) => ({ ...prev, usernameInput: val }));
  const setNicknameInput = (val: string) =>
    setPageState((prev) => ({ ...prev, nicknameInput: val }));
  const setStatusInput = (val: StatusFilterValue) =>
    setPageState((prev) => ({ ...prev, statusInput: val }));
  const setDeptFilterInput = (val: string) =>
    setPageState((prev) => ({ ...prev, deptFilterInput: val }));
  const setRoleFilterInput = (val: string) =>
    setPageState((prev) => ({ ...prev, roleFilterInput: val }));
  const setQuery = (updater: UserListQuery | ((prev: UserListQuery) => UserListQuery)) =>
    setPageState((prev) => ({
      ...prev,
      query: typeof updater === 'function' ? updater(prev.query) : updater,
    }));

  // 弹窗本地 UI 状态（不跨标签恢复）
  const [formOpen, setFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<SystemUserRecord | null>(null);
  const [resetTarget, setResetTarget] = useState<SystemUserRecord | null>(null);
  const [confirmAction, setConfirmAction] = useState<PendingConfirmAction | null>(null);

  const usersQueryKey = ['system', 'users', query] as const;

  const usersQuery = useQuery({
    queryKey: usersQueryKey,
    queryFn: ({ signal }) => listSystemUsers(query, signal),
  });

  const handleManualRefresh = useManualRefetch(usersQuery.refetch, {
    queryKey: usersQueryKey,
    id: 'refresh-users',
    successMessage: '管理员列表已刷新',
    errorMessage: '刷新管理员列表失败',
  });

  useRestoreTabScroll('/system/users', !usersQuery.isPending);

  // 消费仅需认证即可访问的启用态部门选项树（不依赖 system:dept:list 权限）
  const deptOptionsQuery = useQuery({
    queryKey: ['system', 'depts', 'options'] as const,
    queryFn: ({ signal }) => listSystemDeptOptions(signal),
    retry: false,
  });

  // 消费仅需认证即可访问的启用态角色选项（不依赖 system:role:list 权限）
  const roleOptionsQuery = useQuery({
    queryKey: ['system', 'roles', 'options'] as const,
    queryFn: ({ signal }) => listSystemRoleOptions(signal),
    retry: false,
  });

  const deptOptions = useMemo(
    () => (Array.isArray(deptOptionsQuery.data) ? deptOptionsQuery.data : []),
    [deptOptionsQuery.data]
  );
  const roleOptions = useMemo(
    () => (Array.isArray(roleOptionsQuery.data) ? roleOptionsQuery.data : []),
    [roleOptionsQuery.data]
  );
  const flatDeptFilterOptions = useMemo(() => flattenDeptTreeOptions(deptOptions), [deptOptions]);
  const deptFilterItemsMap = useMemo(() => {
    const map: Record<string, string> = { all: '全部部门' };
    for (const opt of flatDeptFilterOptions) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [flatDeptFilterOptions]);

  const roleFilterItemsMap = useMemo(() => {
    const map: Record<string, string> = { all: '全部角色' };
    for (const opt of roleOptions) {
      map[String(opt.id)] = opt.name;
    }
    return map;
  }, [roleOptions]);

  const invalidateUsers = () => {
    void queryClient.invalidateQueries({ queryKey: ['system', 'users'] });
  };

  const handleSearch = () => {
    setQuery((prev) => ({
      ...prev,
      page: 1,
      username: usernameInput.trim(),
      nickname: nicknameInput.trim(),
      status: statusInput === 'all' ? '' : statusInput,
      dept_id: deptFilterInput === 'all' ? '' : deptFilterInput,
      role_id: roleFilterInput === 'all' ? '' : roleFilterInput,
    }));
  };

  const handleResetFilters = () => {
    setUsernameInput('');
    setNicknameInput('');
    setStatusInput('all');
    setDeptFilterInput('all');
    setRoleFilterInput('all');
    setQuery({
      page: 1,
      page_size: 20,
      username: '',
      nickname: '',
      status: '',
      dept_id: '',
      role_id: '',
      sort_by: 'id',
      sort_dir: 'desc',
    });
  };

  const canUpdate = hasPermission('system:user:update');
  const canResetPassword = hasPermission('system:user:reset-password');
  const canKick = hasPermission('system:user:kick');
  const canDelete = hasPermission('system:user:delete');
  const hasAnyRowAction = canUpdate || canResetPassword || canKick || canDelete;

  const total = usersQuery.data?.total ?? 0;
  const pageSize = usersQuery.data?.page_size ?? query.page_size;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const items = usersQuery.data?.items ?? [];
  const visiblePages = buildVisiblePages(query.page, totalPages);

  const getConfirmMeta = (action: PendingConfirmAction | null) => {
    if (!action) {
      return {
        title: '',
        description: '',
        confirmLabel: '确认',
        successMessage: '',
        destructive: false,
      };
    }
    if (action.type === 'delete') {
      return {
        title: '确认删除管理员',
        description: `将永久删除管理员「${action.user.username}」并立即吊销其全部在线会话，此操作不可恢复。`,
        confirmLabel: '确认删除',
        successMessage: `已删除管理员「${action.user.username}」`,
        destructive: true,
      };
    }
    if (action.type === 'kick') {
      return {
        title: '确认强制下线',
        description: `将立即吊销管理员「${action.user.username}」在所有设备上的登录会话。`,
        confirmLabel: '确认下线',
        successMessage: `已强制「${action.user.username}」下线`,
        destructive: false,
      };
    }
    return {
      title: action.nextStatus === 0 ? '确认禁用管理员' : '确认启用管理员',
      description:
        action.nextStatus === 0
          ? `禁用「${action.user.username}」后，该账号将无法登录且所有活跃会话立即失效。`
          : `启用「${action.user.username}」后，该账号可重新登录后台。`,
      confirmLabel: action.nextStatus === 0 ? '确认禁用' : '确认启用',
      successMessage:
        action.nextStatus === 0
          ? `已禁用管理员「${action.user.username}」`
          : `已启用管理员「${action.user.username}」`,
      destructive: action.nextStatus === 0,
    };
  };

  const confirmMeta = getConfirmMeta(confirmAction);

  const executeConfirmAction = async () => {
    if (!confirmAction) {
      return;
    }
    if (confirmAction.type === 'delete') {
      await deleteSystemUser(confirmAction.user.id);
    } else if (confirmAction.type === 'kick') {
      await kickSystemUser(confirmAction.user.id);
    } else {
      await updateSystemUser(confirmAction.user.id, {
        nickname: confirmAction.user.nickname,
        status: confirmAction.nextStatus,
        email: confirmAction.user.email,
        phone: confirmAction.user.phone,
        remark: confirmAction.user.remark,
      });
    }
    invalidateUsers();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-4">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              handleSearch();
            }}
          >
            <Input
              aria-label="按用户名筛选"
              placeholder="用户名"
              className="w-36"
              value={usernameInput}
              onChange={(e) => setUsernameInput(e.target.value)}
            />
            <Input
              aria-label="按昵称筛选"
              placeholder="昵称"
              className="w-36"
              value={nicknameInput}
              onChange={(e) => setNicknameInput(e.target.value)}
            />
            <ClearableSelect
              hasValue={deptFilterInput !== 'all'}
              clearLabel="清除部门筛选"
              onClear={() => setDeptFilterInput('all')}
            >
              <Select
                items={deptFilterItemsMap}
                value={deptFilterInput}
                onValueChange={(val) => {
                  if (typeof val === 'string') {
                    setDeptFilterInput(val);
                  }
                }}
              >
                <SelectTrigger aria-label="按部门筛选" className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部部门</SelectItem>
                  {flatDeptFilterOptions.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </ClearableSelect>
            <ClearableSelect
              hasValue={roleFilterInput !== 'all'}
              clearLabel="清除角色筛选"
              onClear={() => setRoleFilterInput('all')}
            >
              <Select
                items={roleFilterItemsMap}
                value={roleFilterInput}
                onValueChange={(val) => {
                  if (typeof val === 'string') {
                    setRoleFilterInput(val);
                  }
                }}
              >
                <SelectTrigger aria-label="按角色筛选" className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部角色</SelectItem>
                  {roleOptions.map((opt) => (
                    <SelectItem key={String(opt.id)} value={String(opt.id)}>
                      {opt.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </ClearableSelect>
            <ClearableSelect
              hasValue={statusInput !== 'all'}
              clearLabel="清除状态筛选"
              onClear={() => setStatusInput('all')}
            >
              <Select
                items={STATUS_FILTER_ITEMS}
                value={statusInput}
                onValueChange={(val) => {
                  if (val === 'all' || val === '1' || val === '0') {
                    setStatusInput(val);
                  }
                }}
              >
                <SelectTrigger aria-label="按状态筛选" className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="1">启用</SelectItem>
                  <SelectItem value="0">禁用</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>
            <Select
              items={SORT_FIELD_ITEMS}
              value={query.sort_by ?? 'id'}
              onValueChange={(val) => {
                if (
                  val === 'id' ||
                  val === 'username' ||
                  val === 'status' ||
                  val === 'last_login_at' ||
                  val === 'created_at'
                ) {
                  setQuery((prev) => ({
                    ...prev,
                    page: 1,
                    sort_by: val,
                  }));
                }
              }}
            >
              <SelectTrigger aria-label="排序字段" className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="id">按 ID 排序</SelectItem>
                <SelectItem value="username">按用户名排序</SelectItem>
                <SelectItem value="status">按状态排序</SelectItem>
                <SelectItem value="last_login_at">按最近登录排序</SelectItem>
                <SelectItem value="created_at">按创建时间排序</SelectItem>
              </SelectContent>
            </Select>
            <Select
              items={SORT_DIR_ITEMS}
              value={query.sort_dir ?? 'desc'}
              onValueChange={(val) => {
                if (val === 'desc' || val === 'asc') {
                  setQuery((prev) => ({
                    ...prev,
                    page: 1,
                    sort_dir: val,
                  }));
                }
              }}
            >
              <SelectTrigger aria-label="排序方向" className="w-24">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="desc">降序</SelectItem>
                <SelectItem value="asc">升序</SelectItem>
              </SelectContent>
            </Select>

            <Button type="submit" variant="secondary">
              <Search aria-hidden="true" />
              查询
            </Button>
            <Button type="button" variant="outline" onClick={handleResetFilters}>
              重置
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="刷新"
                onClick={() => void handleManualRefresh()}
                disabled={usersQuery.isFetching}
              >
                <RefreshCw
                  className={usersQuery.isFetching ? 'size-4 animate-spin' : 'size-4'}
                  aria-hidden="true"
                />
              </Button>
              <PermissionGuard code="system:user:create">
                <Button
                  type="button"
                  onClick={() => {
                    setEditingUser(null);
                    setFormOpen(true);
                  }}
                >
                  <Plus aria-hidden="true" />
                  新建管理员
                </Button>
              </PermissionGuard>
            </div>
          </form>

          {usersQuery.isPending ? (
            <LoadingView label="正在加载管理员列表..." />
          ) : usersQuery.isError ? (
            <ErrorView
              title="加载管理员列表失败"
              message={
                usersQuery.error instanceof Error
                  ? usersQuery.error.message
                  : '请求失败，请稍后重试。'
              }
              requestId={usersQuery.error instanceof ApiError ? usersQuery.error.requestId : null}
              onRetry={() => void usersQuery.refetch()}
            />
          ) : items.length === 0 ? (
            <EmptyView title="暂无管理员数据" description="当前筛选条件下没有匹配的管理员账号。" />
          ) : (
            <>
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>ID</TableHead>
                      <TableHead>用户名</TableHead>
                      <TableHead>昵称</TableHead>
                      <TableHead>所属部门</TableHead>
                      <TableHead>绑定角色</TableHead>
                      <TableHead>联系方式</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>最近登录</TableHead>
                      {hasAnyRowAction ? <TableHead className="text-right">操作</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((record) => (
                      <TableRow key={String(record.id)}>
                        <TableCell className="font-mono text-xs">{String(record.id)}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{record.username}</span>
                            {record.is_super_admin ? <Badge variant="secondary">超管</Badge> : null}
                          </div>
                        </TableCell>
                        <TableCell>{record.nickname}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {record.dept_name ?? '—'}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {Array.isArray(record.roles) && record.roles.length > 0 ? (
                              record.roles.map((r) => (
                                <Badge
                                  key={String(r.id)}
                                  variant={r.status === 1 ? 'outline' : 'secondary'}
                                >
                                  {r.name}
                                </Badge>
                              ))
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          <div>{record.email ?? '-'}</div>
                          <div>{record.phone ?? '-'}</div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={record.status === 1 ? 'default' : 'destructive'}>
                            {record.status === 1 ? '启用' : '禁用'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          <div>{formatDateTime(record.last_login_at, '从未登录')}</div>
                          {record.last_login_ip ? <div>{record.last_login_ip}</div> : null}
                        </TableCell>
                        {hasAnyRowAction ? (
                          <TableCell className="text-right">
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                render={
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={`操作 ${record.username}`}
                                  />
                                }
                              >
                                <MoreHorizontal aria-hidden="true" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <PermissionGuard code="system:user:update">
                                  <DropdownMenuItem
                                    onClick={() => {
                                      setEditingUser(record);
                                      setFormOpen(true);
                                    }}
                                  >
                                    编辑
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={() =>
                                      setConfirmAction({
                                        type: 'toggle-status',
                                        user: record,
                                        nextStatus: record.status === 1 ? 0 : 1,
                                      })
                                    }
                                  >
                                    {record.status === 1 ? '禁用' : '启用'}
                                  </DropdownMenuItem>
                                </PermissionGuard>
                                <PermissionGuard code="system:user:reset-password">
                                  <DropdownMenuItem onClick={() => setResetTarget(record)}>
                                    重置密码
                                  </DropdownMenuItem>
                                </PermissionGuard>
                                <PermissionGuard code="system:user:kick">
                                  <DropdownMenuItem
                                    onClick={() => setConfirmAction({ type: 'kick', user: record })}
                                  >
                                    强制下线
                                  </DropdownMenuItem>
                                </PermissionGuard>
                                <PermissionGuard code="system:user:delete">
                                  {canUpdate || canResetPassword || canKick ? (
                                    <DropdownMenuSeparator />
                                  ) : null}
                                  <DropdownMenuItem
                                    variant="destructive"
                                    onClick={() =>
                                      setConfirmAction({ type: 'delete', user: record })
                                    }
                                  >
                                    删除
                                  </DropdownMenuItem>
                                </PermissionGuard>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="flex flex-col items-center justify-between gap-2 text-sm text-muted-foreground sm:flex-row">
                <span>
                  共 {total} 条记录，第 {query.page} / {totalPages} 页
                </span>
                <Pagination className="mx-0 w-auto justify-end">
                  <PaginationContent>
                    <PaginationItem>
                      <PaginationPrevious
                        aria-label="上一页"
                        text="上一页"
                        href="#prev"
                        aria-disabled={query.page <= 1}
                        tabIndex={query.page <= 1 ? -1 : undefined}
                        className={query.page <= 1 ? 'pointer-events-none opacity-50' : undefined}
                        onClick={(e) => {
                          e.preventDefault();
                          if (query.page > 1) {
                            setQuery((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }));
                          }
                        }}
                      />
                    </PaginationItem>
                    {visiblePages.map((pageNum) => (
                      <PaginationItem key={pageNum}>
                        <PaginationLink
                          href={`#page-${pageNum}`}
                          isActive={pageNum === query.page}
                          onClick={(e) => {
                            e.preventDefault();
                            if (pageNum !== query.page) {
                              setQuery((prev) => ({ ...prev, page: pageNum }));
                            }
                          }}
                        >
                          {pageNum}
                        </PaginationLink>
                      </PaginationItem>
                    ))}
                    <PaginationItem>
                      <PaginationNext
                        aria-label="下一页"
                        text="下一页"
                        href="#next"
                        aria-disabled={query.page >= totalPages}
                        tabIndex={query.page >= totalPages ? -1 : undefined}
                        className={
                          query.page >= totalPages ? 'pointer-events-none opacity-50' : undefined
                        }
                        onClick={(e) => {
                          e.preventDefault();
                          if (query.page < totalPages) {
                            setQuery((prev) => ({
                              ...prev,
                              page: Math.min(totalPages, prev.page + 1),
                            }));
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

      <UserFormDialog
        open={formOpen}
        editingUser={editingUser}
        deptOptions={deptOptions}
        roleOptions={roleOptions}
        onOpenChange={(nextOpen) => {
          setFormOpen(nextOpen);
          if (!nextOpen) {
            setEditingUser(null);
          }
        }}
        onSaved={invalidateUsers}
      />

      <ResetPasswordDialog
        targetUser={resetTarget}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setResetTarget(null);
          }
        }}
        onSuccess={invalidateUsers}
      />

      <ConfirmActionDialog
        open={confirmAction !== null}
        title={confirmMeta.title}
        description={confirmMeta.description}
        confirmLabel={confirmMeta.confirmLabel}
        successMessage={confirmMeta.successMessage}
        destructive={confirmMeta.destructive}
        mutationKey={
          confirmAction
            ? ['system', 'users', confirmAction.type, String(confirmAction.user.id)]
            : ['system', 'users', 'confirm']
        }
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setConfirmAction(null);
          }
        }}
        onConfirm={executeConfirmAction}
      />
    </div>
  );
}
