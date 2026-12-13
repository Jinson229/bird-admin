import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useAuth } from '@/common/auth/AuthProvider';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { notify } from '@/common/feedback/notify';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
import { useRestoreTabScroll, useTabPageState } from '@/common/navigation/TabsProvider';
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
import { deleteSystemRole, listSystemRoles, listSystemRoleGrantOptions } from '../api/roles';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { RoleFormDialog } from '../components/RoleFormDialog';
import {
  DATA_SCOPE_LABELS,
  type DataScopeValue,
  type RoleListQuery,
  type RoleRecord,
  type RoleSortField,
  type SortDirection,
} from '../types';

type StatusFilterValue = 'all' | '1' | '0';
type ScopeFilterValue = 'all' | DataScopeValue;

const STATUS_FILTER_ITEMS: Record<StatusFilterValue, string> = {
  all: '全部状态',
  '1': '启用',
  '0': '禁用',
};

const SCOPE_FILTER_ITEMS: Record<ScopeFilterValue, string> = {
  all: '全部数据范围',
  '1': DATA_SCOPE_LABELS['1'],
  '2': DATA_SCOPE_LABELS['2'],
  '3': DATA_SCOPE_LABELS['3'],
  '4': DATA_SCOPE_LABELS['4'],
  '5': DATA_SCOPE_LABELS['5'],
};

const SORT_FIELD_ITEMS: Record<RoleSortField, string> = {
  sort: '按排序号',
  id: '按 ID',
  code: '按角色编码',
  status: '按状态',
  created_at: '按创建时间',
};

const SORT_DIR_ITEMS: Record<SortDirection, string> = {
  asc: '升序',
  desc: '降序',
};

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

interface RolesPagePersistedState {
  readonly codeInput: string;
  readonly nameInput: string;
  readonly statusInput: StatusFilterValue;
  readonly scopeInput: ScopeFilterValue;
  readonly query: RoleListQuery;
}

function createInitialRolesPageState(): RolesPagePersistedState {
  return {
    codeInput: '',
    nameInput: '',
    statusInput: 'all',
    scopeInput: 'all',
    query: {
      page: 1,
      page_size: 20,
      code: '',
      name: '',
      status: '',
      data_scope: '',
      sort_by: 'sort',
      sort_dir: 'asc',
    },
  };
}

/**
 * 角色与 5 档数据权限管理页面：
 * - 标准分页查询、筛选、排序与 AbortSignal 竞态保护，按标签实例保存与恢复交互态；
 * - 角色弹窗集成菜单权限树勾选与 5 档数据权限（含自定义部门树勾选）；
 * - 写操作成功后联动失效角色/选项/用户缓存并触发 refreshUser() 刷新当前会话权限。
 */
export function RolesPage() {
  const { hasPermission, refreshUser } = useAuth();
  const queryClient = useQueryClient();

  const [pageState, setPageState] = useTabPageState('/system/roles', createInitialRolesPageState);
  const { codeInput, nameInput, statusInput, scopeInput, query } = pageState;

  const setCodeInput = (val: string) => setPageState((prev) => ({ ...prev, codeInput: val }));
  const setNameInput = (val: string) => setPageState((prev) => ({ ...prev, nameInput: val }));
  const setStatusInput = (val: StatusFilterValue) =>
    setPageState((prev) => ({ ...prev, statusInput: val }));
  const setScopeInput = (val: ScopeFilterValue) =>
    setPageState((prev) => ({ ...prev, scopeInput: val }));
  const setQuery = (updater: RoleListQuery | ((prev: RoleListQuery) => RoleListQuery)) =>
    setPageState((prev) => ({
      ...prev,
      query: typeof updater === 'function' ? updater(prev.query) : updater,
    }));

  const [formOpen, setFormOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoleRecord | null>(null);

  const rolesQueryKey = ['system', 'roles', query] as const;

  const rolesQuery = useQuery({
    queryKey: rolesQueryKey,
    queryFn: ({ signal }) => listSystemRoles(query, signal),
  });

  const handleManualRefresh = useManualRefetch(rolesQuery.refetch, {
    queryKey: rolesQueryKey,
    id: 'refresh-roles',
    successMessage: '角色列表已刷新',
    errorMessage: '刷新角色列表失败',
  });

  useRestoreTabScroll('/system/roles', !rolesQuery.isPending);

  const canCreate = hasPermission('system:role:create');
  const canUpdate = hasPermission('system:role:update') && hasPermission('system:role:view');
  const canDelete = hasPermission('system:role:delete');
  const canWrite = canCreate || canUpdate;
  const hasAnyRowAction = canUpdate || canDelete;

  const menuTreeQuery = useQuery({
    queryKey: ['system', 'roles', 'grant-options'] as const,
    queryFn: ({ signal }) => listSystemRoleGrantOptions(signal),
    enabled: canWrite && formOpen,
    retry: false,
  });

  const deptOptionsQuery = useQuery({
    queryKey: ['system', 'depts', 'options'] as const,
    queryFn: ({ signal }) => listSystemDeptOptions(signal),
    enabled: canWrite && formOpen,
    retry: false,
  });

  const menuTree = useMemo(
    () => (Array.isArray(menuTreeQuery.data) ? menuTreeQuery.data : []),
    [menuTreeQuery.data]
  );
  const deptOptions = useMemo(
    () => (Array.isArray(deptOptionsQuery.data) ? deptOptionsQuery.data : []),
    [deptOptionsQuery.data]
  );

  const syncAfterRoleMutation = () => {
    void queryClient.invalidateQueries({ queryKey: ['system', 'roles'] });
    void queryClient.invalidateQueries({ queryKey: ['system', 'users'] });
    void refreshUser().catch(() => {
      notify.warning('角色已变更，但刷新当前账号权限与菜单失败，请手动刷新页面。');
    });
  };

  const handleSearch = () => {
    setQuery((prev) => ({
      ...prev,
      page: 1,
      code: codeInput.trim(),
      name: nameInput.trim(),
      status: statusInput === 'all' ? '' : statusInput,
      data_scope: scopeInput === 'all' ? '' : scopeInput,
    }));
  };

  const handleReset = () => {
    setCodeInput('');
    setNameInput('');
    setStatusInput('all');
    setScopeInput('all');
    setQuery({
      page: 1,
      page_size: 20,
      code: '',
      name: '',
      status: '',
      data_scope: '',
      sort_by: 'sort',
      sort_dir: 'asc',
    });
  };

  const items = rolesQuery.data?.items ?? [];
  const total = rolesQuery.data?.total ?? 0;
  const pageSize = rolesQuery.data?.page_size ?? query.page_size;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePages = buildVisiblePages(query.page, totalPages);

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
              aria-label="按角色编码筛选"
              placeholder="角色编码"
              className="w-36"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
            />
            <Input
              aria-label="按角色名称筛选"
              placeholder="角色名称"
              className="w-36"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
            />
            <ClearableSelect
              hasValue={scopeInput !== 'all'}
              clearLabel="清除数据范围筛选"
              onClear={() => setScopeInput('all')}
            >
              <Select
                items={SCOPE_FILTER_ITEMS}
                value={scopeInput}
                onValueChange={(val) => {
                  if (
                    val === 'all' ||
                    val === '1' ||
                    val === '2' ||
                    val === '3' ||
                    val === '4' ||
                    val === '5'
                  ) {
                    setScopeInput(val);
                  }
                }}
              >
                <SelectTrigger aria-label="按数据范围筛选" className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部数据范围</SelectItem>
                  <SelectItem value="1">全部数据</SelectItem>
                  <SelectItem value="2">本部门及以下</SelectItem>
                  <SelectItem value="3">仅本部门</SelectItem>
                  <SelectItem value="4">仅本人</SelectItem>
                  <SelectItem value="5">自定义部门</SelectItem>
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
              value={query.sort_by ?? 'sort'}
              onValueChange={(val) => {
                if (
                  val === 'sort' ||
                  val === 'id' ||
                  val === 'code' ||
                  val === 'status' ||
                  val === 'created_at'
                ) {
                  setQuery((prev) => ({ ...prev, page: 1, sort_by: val }));
                }
              }}
            >
              <SelectTrigger aria-label="排序字段" className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sort">按排序号</SelectItem>
                <SelectItem value="id">按 ID</SelectItem>
                <SelectItem value="code">按角色编码</SelectItem>
                <SelectItem value="status">按状态</SelectItem>
                <SelectItem value="created_at">按创建时间</SelectItem>
              </SelectContent>
            </Select>
            <Select
              items={SORT_DIR_ITEMS}
              value={query.sort_dir ?? 'asc'}
              onValueChange={(val) => {
                if (val === 'asc' || val === 'desc') {
                  setQuery((prev) => ({ ...prev, page: 1, sort_dir: val }));
                }
              }}
            >
              <SelectTrigger aria-label="排序方向" className="w-24">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="asc">升序</SelectItem>
                <SelectItem value="desc">降序</SelectItem>
              </SelectContent>
            </Select>

            <Button type="submit" variant="secondary">
              <Search aria-hidden="true" />
              查询
            </Button>
            <Button type="button" variant="outline" onClick={handleReset}>
              重置
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="刷新"
                onClick={() => void handleManualRefresh()}
                disabled={rolesQuery.isFetching}
              >
                <RefreshCw
                  className={rolesQuery.isFetching ? 'size-4 animate-spin' : 'size-4'}
                  aria-hidden="true"
                />
              </Button>
              <PermissionGuard code="system:role:create">
                <Button
                  type="button"
                  onClick={() => {
                    setEditingRole(null);
                    setFormOpen(true);
                  }}
                >
                  <Plus aria-hidden="true" />
                  新建角色
                </Button>
              </PermissionGuard>
            </div>
          </form>

          {rolesQuery.isPending ? (
            <LoadingView label="正在加载角色列表..." />
          ) : rolesQuery.isError ? (
            <ErrorView
              title="加载角色列表失败"
              message={
                rolesQuery.error instanceof Error
                  ? rolesQuery.error.message
                  : '请求失败，请稍后重试。'
              }
              requestId={rolesQuery.error instanceof ApiError ? rolesQuery.error.requestId : null}
              onRetry={() => void rolesQuery.refetch()}
            />
          ) : items.length === 0 ? (
            <EmptyView title="暂无角色数据" description="当前筛选条件下没有匹配的角色记录。" />
          ) : (
            <>
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>ID</TableHead>
                      <TableHead>角色编码</TableHead>
                      <TableHead>角色名称</TableHead>
                      <TableHead>数据权限范围</TableHead>
                      <TableHead>排序</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>备注</TableHead>
                      {hasAnyRowAction ? <TableHead className="text-right">操作</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((record) => {
                      const scopeKey = String(record.data_scope) as DataScopeValue;
                      return (
                        <TableRow key={String(record.id)}>
                          <TableCell className="font-mono text-xs">{String(record.id)}</TableCell>
                          <TableCell className="font-mono text-xs">{record.code}</TableCell>
                          <TableCell className="font-medium">{record.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline">
                              {DATA_SCOPE_LABELS[scopeKey] ?? `范围 ${String(record.data_scope)}`}
                            </Badge>
                          </TableCell>
                          <TableCell>{record.sort}</TableCell>
                          <TableCell>
                            <Badge variant={record.status === 1 ? 'default' : 'destructive'}>
                              {record.status === 1 ? '启用' : '禁用'}
                            </Badge>
                          </TableCell>
                          <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                            {record.remark || '—'}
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
                                      aria-label={`操作 ${record.name}`}
                                    />
                                  }
                                >
                                  <MoreHorizontal aria-hidden="true" />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {canUpdate ? (
                                    <DropdownMenuItem
                                      onClick={() => {
                                        setEditingRole(record);
                                        setFormOpen(true);
                                      }}
                                    >
                                      编辑授权
                                    </DropdownMenuItem>
                                  ) : null}
                                  {canDelete ? (
                                    <>
                                      {canUpdate ? <DropdownMenuSeparator /> : null}
                                      <DropdownMenuItem
                                        variant="destructive"
                                        onClick={() => setDeleteTarget(record)}
                                      >
                                        删除
                                      </DropdownMenuItem>
                                    </>
                                  ) : null}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          ) : null}
                        </TableRow>
                      );
                    })}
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
                    {visiblePages.map((p) => (
                      <PaginationItem key={p}>
                        <PaginationLink
                          href={`#page-${String(p)}`}
                          isActive={p === query.page}
                          onClick={(e) => {
                            e.preventDefault();
                            setQuery((prev) => ({ ...prev, page: p }));
                          }}
                        >
                          {p}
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

      <RoleFormDialog
        open={formOpen}
        editingRole={editingRole}
        menuTree={menuTree}
        deptOptions={deptOptions}
        optionsLoading={menuTreeQuery.isPending || deptOptionsQuery.isPending}
        optionsError={menuTreeQuery.isError ? menuTreeQuery.error : deptOptionsQuery.isError ? deptOptionsQuery.error : null}
        onRetryOptions={() => {
          void menuTreeQuery.refetch();
          void deptOptionsQuery.refetch();
        }}
        onOpenChange={(nextOpen) => {
          setFormOpen(nextOpen);
          if (!nextOpen) {
            setEditingRole(null);
          }
        }}
        onSaved={syncAfterRoleMutation}
      />

      <ConfirmActionDialog
        open={deleteTarget !== null}
        title="确认删除角色"
        mutationKey={
          deleteTarget ? ['system', 'roles', 'delete', String(deleteTarget.id)] : ['system', 'roles', 'delete']
        }
        description={
          deleteTarget
            ? `确定永久删除角色「${deleteTarget.name} (${deleteTarget.code})」吗？若仍有管理员绑定该角色，操作将被安全拦截。`
            : ''
        }
        confirmLabel="确认删除"
        successMessage="角色已删除"
        destructive
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeleteTarget(null);
          }
        }}
        onConfirm={async () => {
          if (!deleteTarget) {
            return;
          }
          await deleteSystemRole(deleteTarget.id);
          syncAfterRoleMutation();
        }}
      />
    </div>
  );
}
