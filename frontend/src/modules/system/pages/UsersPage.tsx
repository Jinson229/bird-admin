import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/common/auth/AuthProvider';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { DataTableCard } from '@/common/components/DataTableCard';
import {
  DataTablePagination,
  DEFAULT_PAGE_SIZE,
} from '@/common/components/DataTablePagination';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
import { useRestoreTabScroll, useTabPageState } from '@/common/navigation/TabsProvider';
import { formatDateTime } from '@/common/utils/dateTime';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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

type PendingConfirmAction =
  | { type: 'delete'; user: SystemUserRecord }
  | { type: 'kick'; user: SystemUserRecord }
  | { type: 'toggle-status'; user: SystemUserRecord; nextStatus: 0 | 1 };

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
      page_size: DEFAULT_PAGE_SIZE,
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
  const { t } = useTranslation(['system', 'common']);
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();

  const statusFilterItems = useMemo<Record<StatusFilterValue, string>>(
    () => ({
      all: t('system:users.filters.allStatus'),
      '1': t('system:users.filters.enabled'),
      '0': t('system:users.filters.disabled'),
    }),
    [t]
  );

  const sortFieldItems = useMemo<Record<UserSortField, string>>(
    () => ({
      id: t('system:users.sort.id', { defaultValue: '按 ID 排序' }),
      username: t('system:users.sort.username', { defaultValue: '按用户名排序' }),
      status: t('system:users.sort.status', { defaultValue: '按状态排序' }),
      last_login_at: t('system:users.sort.lastLoginAt', { defaultValue: '按最近登录排序' }),
      created_at: t('system:users.sort.createdAt', { defaultValue: '按创建时间排序' }),
    }),
    [t]
  );

  const sortDirItems = useMemo<Record<SortDirection, string>>(
    () => ({
      desc: t('common:sort.desc', { defaultValue: '降序' }),
      asc: t('common:sort.asc', { defaultValue: '升序' }),
    }),
    [t]
  );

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
    successMessage: t('common:actions.refresh'),
    errorMessage: t('system:users.table.loadErrorTitle'),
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
    const map: Record<string, string> = { all: t('system:users.filters.allDepts') };
    for (const opt of flatDeptFilterOptions) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [flatDeptFilterOptions, t]);

  const roleFilterItemsMap = useMemo(() => {
    const map: Record<string, string> = { all: t('system:users.filters.allRoles') };
    for (const opt of roleOptions) {
      map[String(opt.id)] = opt.name;
    }
    return map;
  }, [roleOptions, t]);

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
      page_size: DEFAULT_PAGE_SIZE,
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
  const items = usersQuery.data?.items ?? [];

  const getConfirmMeta = (action: PendingConfirmAction | null) => {
    if (!action) {
      return {
        title: '',
        description: '',
        confirmLabel: t('common:actions.confirm'),
        successMessage: '',
        destructive: false,
      };
    }
    if (action.type === 'delete') {
      return {
        title: t('system:users.confirm.deleteTitle'),
        description: t('system:users.confirm.deleteDescription', { name: action.user.username }),
        confirmLabel: t('system:users.confirm.deleteConfirm'),
        successMessage: t('system:users.toasts.deleted', { name: action.user.username }),
        destructive: true,
      };
    }
    if (action.type === 'kick') {
      return {
        title: t('system:users.confirm.kickTitle'),
        description: t('system:users.confirm.kickDescription', { name: action.user.username }),
        confirmLabel: t('system:users.confirm.kickConfirm'),
        successMessage: t('system:users.toasts.kicked'),
        destructive: false,
      };
    }
    const isDisable = action.nextStatus === 0;
    return {
      title: isDisable
        ? t('system:users.confirm.disableTitle', { defaultValue: '确认禁用管理员' })
        : t('system:users.confirm.enableTitle', { defaultValue: '确认启用管理员' }),
      description: isDisable
        ? t('system:users.confirm.disableDescription', {
            name: action.user.username,
            defaultValue: `禁用「${action.user.username}」后，该账号将无法登录且所有活跃会话立即失效。`,
          })
        : t('system:users.confirm.enableDescription', {
            name: action.user.username,
            defaultValue: `启用「${action.user.username}」后，该账号可重新登录后台。`,
          }),
      confirmLabel: isDisable
        ? t('system:users.confirm.disableConfirm', { defaultValue: '确认禁用' })
        : t('system:users.confirm.enableConfirm', { defaultValue: '确认启用' }),
      successMessage: t('system:users.toasts.updated'),
      destructive: isDisable,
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
      <DataTableCard
        toolbar={
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              handleSearch();
            }}
          >
            <ClearableInput
              aria-label={t('system:users.filters.usernameAria')}
              placeholder={t('system:users.table.username')}
              clearLabel={t('system:users.filters.clearUsername')}
              wrapperClassName="w-36"
              value={usernameInput}
              onChange={(e) => setUsernameInput(e.target.value)}
            />
            <ClearableInput
              aria-label={t('system:users.filters.nicknameAria')}
              placeholder={t('system:users.table.nickname')}
              clearLabel={t('system:users.filters.clearNickname')}
              wrapperClassName="w-36"
              value={nicknameInput}
              onChange={(e) => setNicknameInput(e.target.value)}
            />
            <ClearableSelect
              hasValue={deptFilterInput !== 'all'}
              clearLabel={t('system:users.filters.clearDept')}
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
                <SelectTrigger aria-label={t('system:users.filters.deptAria')} className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('system:users.filters.allDepts')}</SelectItem>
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
              clearLabel={t('system:users.filters.clearRole')}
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
                <SelectTrigger aria-label={t('system:users.filters.roleAria')} className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('system:users.filters.allRoles')}</SelectItem>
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
              clearLabel={t('system:users.filters.clearStatus')}
              onClear={() => setStatusInput('all')}
            >
              <Select
                items={statusFilterItems}
                value={statusInput}
                onValueChange={(val) => {
                  if (val === 'all' || val === '1' || val === '0') {
                    setStatusInput(val);
                  }
                }}
              >
                <SelectTrigger aria-label={t('system:users.filters.statusAria')} className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('system:users.filters.allStatus')}</SelectItem>
                  <SelectItem value="1">{t('system:users.filters.enabled')}</SelectItem>
                  <SelectItem value="0">{t('system:users.filters.disabled')}</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>
            <Select
              items={sortFieldItems}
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
              <SelectTrigger
                aria-label={t('common:sort.fieldAria', { defaultValue: '排序字段' })}
                className="w-36"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="id">{sortFieldItems.id}</SelectItem>
                <SelectItem value="username">{sortFieldItems.username}</SelectItem>
                <SelectItem value="status">{sortFieldItems.status}</SelectItem>
                <SelectItem value="last_login_at">{sortFieldItems.last_login_at}</SelectItem>
                <SelectItem value="created_at">{sortFieldItems.created_at}</SelectItem>
              </SelectContent>
            </Select>
            <Select
              items={sortDirItems}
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
              <SelectTrigger
                aria-label={t('common:sort.dirAria', { defaultValue: '排序方向' })}
                className="w-24"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="desc">{sortDirItems.desc}</SelectItem>
                <SelectItem value="asc">{sortDirItems.asc}</SelectItem>
              </SelectContent>
            </Select>

            <Button type="submit" variant="secondary">
              <Search aria-hidden="true" />
              {t('common:actions.search')}
            </Button>
            <Button type="button" variant="outline" onClick={handleResetFilters}>
              {t('common:actions.reset')}
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('common:actions.refresh')}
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
                  {t('system:users.actions.create')}
                </Button>
              </PermissionGuard>
            </div>
          </form>
        }
        isPending={usersQuery.isPending}
        isError={usersQuery.isError}
        isEmpty={items.length === 0}
        loadingView={<LoadingView label={t('common:states.loading')} />}
        errorView={
          <ErrorView
            title={t('system:users.table.loadErrorTitle')}
            message={
              usersQuery.error instanceof Error
                ? usersQuery.error.message
                : t('common:states.errorMessage')
            }
            requestId={usersQuery.error instanceof ApiError ? usersQuery.error.requestId : null}
            onRetry={() => void usersQuery.refetch()}
          />
        }
        emptyView={
          <EmptyView
            title={t('system:users.table.emptyTitle')}
            description={t('system:users.table.emptyDescription')}
          />
        }
        pagination={
          <DataTablePagination
            page={query.page}
            pageSize={query.page_size}
            total={total}
            onPageChange={(nextPage) => setQuery((prev) => ({ ...prev, page: nextPage }))}
            onPageSizeChange={(nextPageSize) =>
              setQuery((prev) => ({ ...prev, page: 1, page_size: nextPageSize }))
            }
          />
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>{t('system:users.table.username')}</TableHead>
              <TableHead>{t('system:users.table.nickname')}</TableHead>
              <TableHead>{t('system:users.table.dept')}</TableHead>
              <TableHead>{t('system:users.table.roles')}</TableHead>
              <TableHead>{t('system:users.table.contact')}</TableHead>
              <TableHead>{t('system:users.table.status')}</TableHead>
              <TableHead>{t('system:users.table.lastLoginAt')}</TableHead>
              {hasAnyRowAction ? (
                <TableHead className="text-right">{t('system:users.table.actions')}</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((record) => (
              <TableRow key={String(record.id)}>
                <TableCell className="font-mono text-xs tabular-nums">
                  {String(record.id)}
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{record.username}</span>
                    {record.is_super_admin ? (
                      <Badge variant="secondary">{t('system:users.table.superAdminBadge')}</Badge>
                    ) : null}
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
                          variant={r.status === 1 ? 'outline' : 'destructive'}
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
                  <div>{record.email ?? '—'}</div>
                  <div>{record.phone ?? '—'}</div>
                </TableCell>
                <TableCell>
                  <Badge variant={record.status === 1 ? 'default' : 'destructive'}>
                    {record.status === 1
                      ? t('common:status.enabled')
                      : t('common:status.disabled')}
                  </Badge>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  <div>{formatDateTime(record.last_login_at, '—')}</div>
                  {record.last_login_ip ? (
                    <div className="font-mono tabular-nums">{record.last_login_ip}</div>
                  ) : null}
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
                            aria-label={t('system:users.actions.moreAria', {
                              username: record.username,
                            })}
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
                            {t('system:users.actions.edit')}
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
                            {record.status === 1
                              ? t('common:status.disabled')
                              : t('common:status.enabled')}
                          </DropdownMenuItem>
                        </PermissionGuard>
                        <PermissionGuard code="system:user:reset-password">
                          <DropdownMenuItem onClick={() => setResetTarget(record)}>
                            {t('system:users.actions.resetPassword')}
                          </DropdownMenuItem>
                        </PermissionGuard>
                        <PermissionGuard code="system:user:kick">
                          <DropdownMenuItem
                            onClick={() => setConfirmAction({ type: 'kick', user: record })}
                          >
                            {t('system:users.actions.kick')}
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
                            {t('system:users.actions.delete')}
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
      </DataTableCard>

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
