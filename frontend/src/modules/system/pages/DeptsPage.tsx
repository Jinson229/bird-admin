import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/common/auth/AuthProvider';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { DataTableCard } from '@/common/components/DataTableCard';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { notify } from '@/common/feedback/notify';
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
import { deleteSystemDept, listSystemDepts } from '../api/depts';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { DeptFormDialog } from '../components/DeptFormDialog';
import type { DeptListQuery, DeptTreeNode } from '../types';

type StatusFilterValue = 'all' | '1' | '0';

interface FlattenedDeptRow {
  node: DeptTreeNode;
  depth: number;
  hasChildren: boolean;
}

function collectExpandableIds(nodes: readonly DeptTreeNode[]): string[] {
  const ids: string[] = [];
  for (const node of nodes) {
    if (node.children.length > 0) {
      ids.push(String(node.id));
      ids.push(...collectExpandableIds(node.children));
    }
  }
  return ids;
}

function flattenVisibleDeptRows(
  nodes: readonly DeptTreeNode[],
  collapsedIds: ReadonlySet<string>,
  depth = 0
): FlattenedDeptRow[] {
  const rows: FlattenedDeptRow[] = [];
  for (const node of nodes) {
    const id = String(node.id);
    const hasChildren = node.children.length > 0;
    rows.push({ node, depth, hasChildren });
    if (hasChildren && !collapsedIds.has(id)) {
      rows.push(...flattenVisibleDeptRows(node.children, collapsedIds, depth + 1));
    }
  }
  return rows;
}

interface DeptsPagePersistedState {
  readonly nameInput: string;
  readonly statusInput: StatusFilterValue;
  readonly appliedQuery: DeptListQuery;
  readonly collapsedIds: readonly string[];
}

function createInitialDeptsPageState(): DeptsPagePersistedState {
  return {
    nameInput: '',
    statusInput: 'all',
    appliedQuery: {},
    collapsedIds: [],
  };
}

/**
 * 组织架构部门树管理页面：
 * - 非分页树形表格（支持展开/收起、按名称与状态筛选、加载/空/错态视图，按标签实例保存与恢复）；
 * - 严格按权限码控制新建/新增子部门/编辑/删除入口；
 * - 写操作成功后同步失效部门树、部门下拉选项与管理员列表缓存，并在涉及当前用户所属部门时刷新会话。
 */
export function DeptsPage() {
  const { t } = useTranslation(['system', 'common']);
  const { user: currentUser, hasPermission, refreshUser } = useAuth();
  const queryClient = useQueryClient();

  const statusFilterItems = useMemo<Record<StatusFilterValue, string>>(
    () => ({
      all: t('system:depts.filters.allStatus'),
      '1': t('system:depts.filters.enabled'),
      '0': t('system:depts.filters.disabled'),
    }),
    [t]
  );

  const [pageState, setPageState] = useTabPageState('/system/depts', createInitialDeptsPageState);
  const { nameInput, statusInput, appliedQuery } = pageState;
  const collapsedIds = useMemo(() => new Set(pageState.collapsedIds), [pageState.collapsedIds]);

  const setNameInput = (val: string) => setPageState((prev) => ({ ...prev, nameInput: val }));
  const setStatusInput = (val: StatusFilterValue) =>
    setPageState((prev) => ({ ...prev, statusInput: val }));
  const setAppliedQuery = (val: DeptListQuery) =>
    setPageState((prev) => ({ ...prev, appliedQuery: val }));
  const setCollapsedIds = (updater: Set<string> | ((prev: Set<string>) => Set<string>)) =>
    setPageState((prev) => {
      const prevSet = new Set(prev.collapsedIds);
      const nextSet = typeof updater === 'function' ? updater(prevSet) : updater;
      return { ...prev, collapsedIds: Array.from(nextSet) };
    });

  const [formOpen, setFormOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<DeptTreeNode | null>(null);
  const [defaultParentId, setDefaultParentId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeptTreeNode | null>(null);

  const deptsQueryKey = ['system', 'depts', appliedQuery] as const;

  const deptsQuery = useQuery({
    queryKey: deptsQueryKey,
    queryFn: ({ signal }) => listSystemDepts(appliedQuery, signal),
  });

  const handleManualRefresh = useManualRefetch(deptsQuery.refetch, {
    queryKey: deptsQueryKey,
    id: 'refresh-depts',
    successMessage: t('common:actions.refresh'),
    errorMessage: t('system:depts.table.loadErrorTitle'),
  });

  useRestoreTabScroll('/system/depts', !deptsQuery.isPending);

  // 完整未筛选部门树，用于编辑弹窗上级部门选择（确保筛选态下编辑仍可选全部合法父部门）
  const fullTreeQuery = useQuery({
    queryKey: ['system', 'depts', 'full-tree'],
    queryFn: ({ signal }) => listSystemDepts({}, signal),
  });

  const deptNodes = useMemo(
    () => (Array.isArray(deptsQuery.data) ? deptsQuery.data : []),
    [deptsQuery.data]
  );
  const fullTree = useMemo(
    () => (Array.isArray(fullTreeQuery.data) ? fullTreeQuery.data : deptNodes),
    [fullTreeQuery.data, deptNodes]
  );

  const visibleRows = useMemo(
    () => flattenVisibleDeptRows(deptNodes, collapsedIds),
    [deptNodes, collapsedIds]
  );

  const canCreate = hasPermission('system:dept:create');
  const canUpdate = hasPermission('system:dept:update');
  const canDelete = hasPermission('system:dept:delete');
  const hasAnyRowAction = canCreate || canUpdate || canDelete;

  const invalidateAfterDeptMutation = (affectedDeptId?: number | string) => {
    void queryClient.invalidateQueries({ queryKey: ['system', 'depts'] });
    void queryClient.invalidateQueries({ queryKey: ['system', 'users'] });
    if (
      affectedDeptId !== undefined &&
      currentUser?.deptId &&
      String(affectedDeptId) === String(currentUser.deptId)
    ) {
      void refreshUser().catch(() => {
        notify.warning(t('system:menus.toasts.refreshNavFailed'));
      });
    }
  };

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleExpandAll = () => {
    setCollapsedIds(new Set());
  };

  const handleCollapseAll = () => {
    setCollapsedIds(new Set(collectExpandableIds(deptNodes)));
  };

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAppliedQuery({
      name: nameInput.trim() || undefined,
      status: statusInput === 'all' ? undefined : statusInput,
    });
  };

  const handleReset = () => {
    setNameInput('');
    setStatusInput('all');
    setAppliedQuery({});
  };

  const openCreateRoot = () => {
    setEditingDept(null);
    setDefaultParentId(null);
    setFormOpen(true);
  };

  const openCreateChild = (parent: DeptTreeNode) => {
    setEditingDept(null);
    setDefaultParentId(String(parent.id));
    setFormOpen(true);
  };

  const openEdit = (dept: DeptTreeNode) => {
    setEditingDept(dept);
    setDefaultParentId(null);
    setFormOpen(true);
  };

  const requestId = deptsQuery.error instanceof ApiError ? deptsQuery.error.requestId : null;
  const errorMessage =
    deptsQuery.error instanceof Error
      ? deptsQuery.error.message
      : t('system:depts.table.loadErrorTitle');

  return (
    <div className="space-y-4">
      <DataTableCard
        toolbar={
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
            <ClearableInput
              aria-label={t('system:depts.filters.nameAria')}
              placeholder={t('system:depts.filters.namePlaceholder')}
              clearLabel={t('system:depts.filters.clearName')}
              wrapperClassName="w-48"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
            />
            <ClearableSelect
              hasValue={statusInput !== 'all'}
              clearLabel={t('system:depts.filters.clearStatus')}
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
                <SelectTrigger aria-label={t('system:depts.filters.statusAria')} className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('system:depts.filters.allStatus')}</SelectItem>
                  <SelectItem value="1">{t('system:depts.filters.enabled')}</SelectItem>
                  <SelectItem value="0">{t('system:depts.filters.disabled')}</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>

            <Button type="submit" variant="secondary">
              <Search aria-hidden="true" />
              {t('common:actions.search')}
            </Button>
            <Button type="button" variant="outline" onClick={handleReset}>
              {t('common:actions.reset')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={handleExpandAll}>
              {t('common:actions.expandAll')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={handleCollapseAll}>
              {t('common:actions.collapseAll')}
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('common:actions.refresh')}
                onClick={() => void handleManualRefresh()}
                disabled={deptsQuery.isFetching}
              >
                <RefreshCw
                  className={deptsQuery.isFetching ? 'size-4 animate-spin' : 'size-4'}
                  aria-hidden="true"
                />
              </Button>
              <PermissionGuard code="system:dept:create">
                <Button type="button" onClick={openCreateRoot}>
                  <Plus aria-hidden="true" />
                  {t('system:depts.actions.create')}
                </Button>
              </PermissionGuard>
            </div>
          </form>
        }
        isPending={deptsQuery.isPending}
        isError={deptsQuery.isError}
        isEmpty={visibleRows.length === 0}
        loadingView={<LoadingView label={t('common:states.loading')} />}
        errorView={
          <ErrorView
            title={t('system:depts.table.loadErrorTitle')}
            message={errorMessage}
            requestId={requestId}
            onRetry={() => void deptsQuery.refetch()}
          />
        }
        emptyView={
          <EmptyView
            title={t('system:depts.table.emptyTitle')}
            description={t('system:depts.table.emptyDescription')}
          />
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('system:depts.table.name')}</TableHead>
              <TableHead className="w-24">{t('system:depts.table.sort')}</TableHead>
              <TableHead className="w-24">{t('system:depts.table.status')}</TableHead>
              <TableHead>{t('system:depts.table.remark')}</TableHead>
              <TableHead className="w-48">{t('system:depts.table.updatedAt')}</TableHead>
              {hasAnyRowAction ? (
                <TableHead className="w-20 text-right">{t('system:depts.table.actions')}</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map(({ node, depth, hasChildren }) => {
              const id = String(node.id);
              const isCollapsed = collapsedIds.has(id);
              return (
                <TableRow key={id}>
                  <TableCell className="font-medium">
                    <div
                      className="flex items-center gap-1.5"
                      style={{ paddingLeft: `${String(depth * 20)}px` }}
                    >
                      {hasChildren ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={
                            isCollapsed
                              ? t('system:depts.actions.expandRow', { name: node.name })
                              : t('system:depts.actions.collapseRow', { name: node.name })
                          }
                          onClick={() => toggleCollapse(id)}
                        >
                          {isCollapsed ? (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                          )}
                        </Button>
                      ) : (
                        <span className="inline-block w-6 shrink-0" aria-hidden="true" />
                      )}
                      <span>{node.name}</span>
                    </div>
                  </TableCell>
                  <TableCell>{node.sort}</TableCell>
                  <TableCell>
                    <Badge variant={node.status === 1 ? 'default' : 'destructive'}>
                      {node.status === 1
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-xs truncate text-muted-foreground">
                    {node.remark || '—'}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {formatDateTime(node.updated_at)}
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
                              aria-label={t('system:depts.actions.moreAria', { name: node.name })}
                            />
                          }
                        >
                          <MoreHorizontal className="size-4" aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {canCreate ? (
                            <DropdownMenuItem onClick={() => openCreateChild(node)}>
                              {t('system:depts.actions.createChild')}
                            </DropdownMenuItem>
                          ) : null}
                          {canUpdate ? (
                            <DropdownMenuItem onClick={() => openEdit(node)}>
                              {t('system:depts.actions.edit')}
                            </DropdownMenuItem>
                          ) : null}
                          {canDelete ? (
                            <>
                              {canCreate || canUpdate ? <DropdownMenuSeparator /> : null}
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() => setDeleteTarget(node)}
                              >
                                {t('system:depts.actions.delete')}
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

      <DeptFormDialog
        open={formOpen}
        editingDept={editingDept}
        defaultParentId={defaultParentId}
        deptTree={fullTree}
        onOpenChange={setFormOpen}
        onSaved={(saved) => invalidateAfterDeptMutation(saved.id)}
      />

      <ConfirmActionDialog
        open={deleteTarget !== null}
        title={t('system:depts.confirm.deleteTitle')}
        mutationKey={
          deleteTarget
            ? ['system', 'depts', 'delete', String(deleteTarget.id)]
            : ['system', 'depts', 'delete']
        }
        description={
          deleteTarget
            ? t('system:depts.confirm.deleteDescription', { name: deleteTarget.name })
            : ''
        }
        confirmLabel={t('system:depts.confirm.deleteConfirm')}
        successMessage={t('system:depts.toasts.deleted')}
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
          const targetId = deleteTarget.id;
          await deleteSystemDept(targetId);
          invalidateAfterDeptMutation(targetId);
        }}
      />
    </div>
  );
}
