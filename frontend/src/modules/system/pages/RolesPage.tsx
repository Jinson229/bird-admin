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
import { notify } from '@/common/feedback/notify';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
import { useLocale } from '@/common/i18n/I18nProvider';
import { useRestoreTabScroll, useTabPageState } from '@/common/navigation/TabsProvider';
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
import { deleteSystemRole, listSystemRoles, listSystemRoleGrantOptions } from '../api/roles';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { RoleFormDialog } from '../components/RoleFormDialog';
import {
  type DataScopeValue,
  type RoleListQuery,
  type RoleRecord,
  type RoleSortField,
  type SortDirection,
} from '../types';

type StatusFilterValue = 'all' | '1' | '0';
type ScopeFilterValue = 'all' | DataScopeValue;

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
      page_size: DEFAULT_PAGE_SIZE,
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
  const { t } = useTranslation(['system', 'common']);
  const { locale } = useLocale();
  const { hasPermission, refreshUser } = useAuth();
  const queryClient = useQueryClient();

  const statusFilterItems = useMemo<Record<StatusFilterValue, string>>(
    () => ({
      all: t('system:roles.filters.allStatus'),
      '1': t('system:roles.filters.enabled'),
      '0': t('system:roles.filters.disabled'),
    }),
    [t]
  );

  const dataScopeLabels = useMemo<Record<DataScopeValue, string>>(
    () => ({
      '1': t('system:dataScope.1'),
      '2': t('system:dataScope.2'),
      '3': t('system:dataScope.3'),
      '4': t('system:dataScope.4'),
      '5': t('system:dataScope.5'),
    }),
    [t]
  );

  const scopeFilterItems = useMemo<Record<ScopeFilterValue, string>>(
    () => ({
      all: t('system:roles.filters.allDataScopes'),
      '1': dataScopeLabels['1'],
      '2': dataScopeLabels['2'],
      '3': dataScopeLabels['3'],
      '4': dataScopeLabels['4'],
      '5': dataScopeLabels['5'],
    }),
    [t, dataScopeLabels]
  );

  const sortFieldItems = useMemo<Record<RoleSortField, string>>(
    () => ({
      sort: t('system:roles.sort.sort'),
      id: t('system:roles.sort.id'),
      code: t('system:roles.sort.code'),
      status: t('system:roles.sort.status'),
      created_at: t('system:roles.sort.createdAt'),
    }),
    [t]
  );

  const sortDirItems = useMemo<Record<SortDirection, string>>(
    () => ({
      asc: t('common:sort.asc', { defaultValue: '升序' }),
      desc: t('common:sort.desc', { defaultValue: '降序' }),
    }),
    [t]
  );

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
    successMessage: t('common:actions.refresh'),
    errorMessage: t('system:roles.table.loadErrorTitle'),
  });

  useRestoreTabScroll('/system/roles', !rolesQuery.isPending);

  const canCreate = hasPermission('system:role:create');
  const canUpdate = hasPermission('system:role:update') && hasPermission('system:role:view');
  const canDelete = hasPermission('system:role:delete');
  const canWrite = canCreate || canUpdate;
  const hasAnyRowAction = canUpdate || canDelete;

  // 角色授权树响应含按语言解析的 display_title，将 locale 纳入 queryKey 隔离在途旧语言请求，写操作沿用前缀键失效
  const menuTreeQuery = useQuery({
    queryKey: ['system', 'roles', 'grant-options', locale] as const,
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
      notify.warning(t('system:roles.toasts.refreshNavFailed'));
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
      page_size: DEFAULT_PAGE_SIZE,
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
              aria-label={t('system:roles.filters.codeAria')}
              placeholder={t('system:roles.filters.codePlaceholder')}
              clearLabel={t('system:roles.filters.clearCode')}
              wrapperClassName="w-36"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
            />
            <ClearableInput
              aria-label={t('system:roles.filters.nameAria')}
              placeholder={t('system:roles.filters.namePlaceholder')}
              clearLabel={t('system:roles.filters.clearName')}
              wrapperClassName="w-36"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
            />
            <ClearableSelect
              hasValue={scopeInput !== 'all'}
              clearLabel={t('system:roles.filters.clearDataScope')}
              onClear={() => setScopeInput('all')}
            >
              <Select
                items={scopeFilterItems}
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
                <SelectTrigger aria-label={t('system:roles.filters.dataScopeAria')} className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{scopeFilterItems.all}</SelectItem>
                  <SelectItem value="1">{dataScopeLabels['1']}</SelectItem>
                  <SelectItem value="2">{dataScopeLabels['2']}</SelectItem>
                  <SelectItem value="3">{dataScopeLabels['3']}</SelectItem>
                  <SelectItem value="4">{dataScopeLabels['4']}</SelectItem>
                  <SelectItem value="5">{dataScopeLabels['5']}</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>
            <ClearableSelect
              hasValue={statusInput !== 'all'}
              clearLabel={t('system:roles.filters.clearStatus')}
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
                <SelectTrigger aria-label={t('system:roles.filters.statusAria')} className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('system:roles.filters.allStatus')}</SelectItem>
                  <SelectItem value="1">{t('system:roles.filters.enabled')}</SelectItem>
                  <SelectItem value="0">{t('system:roles.filters.disabled')}</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>
            <Select
              items={sortFieldItems}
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
              <SelectTrigger
                aria-label={t('common:sort.fieldAria', { defaultValue: '排序字段' })}
                className="w-32"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sort">{sortFieldItems.sort}</SelectItem>
                <SelectItem value="id">{sortFieldItems.id}</SelectItem>
                <SelectItem value="code">{sortFieldItems.code}</SelectItem>
                <SelectItem value="status">{sortFieldItems.status}</SelectItem>
                <SelectItem value="created_at">{sortFieldItems.created_at}</SelectItem>
              </SelectContent>
            </Select>
            <Select
              items={sortDirItems}
              value={query.sort_dir ?? 'asc'}
              onValueChange={(val) => {
                if (val === 'asc' || val === 'desc') {
                  setQuery((prev) => ({ ...prev, page: 1, sort_dir: val }));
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
                <SelectItem value="asc">{sortDirItems.asc}</SelectItem>
                <SelectItem value="desc">{sortDirItems.desc}</SelectItem>
              </SelectContent>
            </Select>

            <Button type="submit" variant="secondary">
              <Search aria-hidden="true" />
              {t('common:actions.search')}
            </Button>
            <Button type="button" variant="outline" onClick={handleReset}>
              {t('common:actions.reset')}
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('common:actions.refresh')}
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
                  {t('system:roles.actions.create')}
                </Button>
              </PermissionGuard>
            </div>
          </form>
        }
        isPending={rolesQuery.isPending}
        isError={rolesQuery.isError}
        isEmpty={items.length === 0}
        loadingView={<LoadingView label={t('common:states.loading')} />}
        errorView={
          <ErrorView
            title={t('system:roles.table.loadErrorTitle')}
            message={
              rolesQuery.error instanceof Error
                ? rolesQuery.error.message
                : t('common:states.errorMessage')
            }
            requestId={rolesQuery.error instanceof ApiError ? rolesQuery.error.requestId : null}
            onRetry={() => void rolesQuery.refetch()}
          />
        }
        emptyView={
          <EmptyView
            title={t('system:roles.table.emptyTitle')}
            description={t('system:roles.table.emptyDescription')}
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
              <TableHead>{t('system:roles.table.code')}</TableHead>
              <TableHead>{t('system:roles.table.name')}</TableHead>
              <TableHead>{t('system:roles.table.dataScope')}</TableHead>
              <TableHead>{t('system:roles.table.sort')}</TableHead>
              <TableHead>{t('system:roles.table.status')}</TableHead>
              <TableHead>{t('system:roles.table.remark')}</TableHead>
              {hasAnyRowAction ? (
                <TableHead className="text-right">{t('system:roles.table.actions')}</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((record) => {
              const scopeKey = String(record.data_scope) as DataScopeValue;
              return (
                <TableRow key={String(record.id)}>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {String(record.id)}
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {record.code}
                  </TableCell>
                  <TableCell className="font-medium">{record.name}</TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {dataScopeLabels[scopeKey] ?? String(record.data_scope)}
                    </Badge>
                  </TableCell>
                  <TableCell>{record.sort}</TableCell>
                  <TableCell>
                    <Badge variant={record.status === 1 ? 'default' : 'destructive'}>
                      {record.status === 1
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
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
                              aria-label={t('system:roles.actions.moreAria', { name: record.name })}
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
                              {t('system:roles.actions.edit')}
                            </DropdownMenuItem>
                          ) : null}
                          {canDelete ? (
                            <>
                              {canUpdate ? <DropdownMenuSeparator /> : null}
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() => setDeleteTarget(record)}
                              >
                                {t('system:roles.actions.delete')}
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
      </DataTableCard>

      <RoleFormDialog
        open={formOpen}
        editingRole={editingRole}
        menuTree={menuTree}
        deptOptions={deptOptions}
        menuOptionsLoading={menuTreeQuery.isPending}
        menuOptionsError={menuTreeQuery.isError ? menuTreeQuery.error : null}
        deptOptionsLoading={deptOptionsQuery.isPending}
        deptOptionsError={deptOptionsQuery.isError ? deptOptionsQuery.error : null}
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
        title={t('system:roles.confirm.deleteTitle')}
        mutationKey={
          deleteTarget
            ? ['system', 'roles', 'delete', String(deleteTarget.id)]
            : ['system', 'roles', 'delete']
        }
        description={
          deleteTarget
            ? t('system:roles.confirm.deleteDescription', {
                name: deleteTarget.name,
                code: deleteTarget.code,
              })
            : ''
        }
        confirmLabel={t('system:roles.confirm.deleteConfirm')}
        successMessage={t('system:roles.toasts.deleted')}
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
