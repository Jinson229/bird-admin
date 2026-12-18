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

const STATUS_FILTER_ITEMS: Record<StatusFilterValue, string> = {
  all: '全部状态',
  '1': '启用',
  '0': '禁用',
};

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
  const { user: currentUser, hasPermission, refreshUser } = useAuth();
  const queryClient = useQueryClient();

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
    successMessage: '部门树已刷新',
    errorMessage: '刷新部门树失败',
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
        notify.warning('部门信息已更新，但刷新当前账号所属部门显示失败，请手动刷新页面。');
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
    deptsQuery.error instanceof Error ? deptsQuery.error.message : '加载部门树失败，请稍后重试。';

  return (
    <div className="space-y-4">
      <DataTableCard
        toolbar={
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
            <ClearableInput
              aria-label="按部门名称筛选"
              placeholder="部门名称"
              clearLabel="清除部门名称筛选"
              wrapperClassName="w-48"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
            />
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

            <Button type="submit" variant="secondary">
              <Search aria-hidden="true" />
              查询
            </Button>
            <Button type="button" variant="outline" onClick={handleReset}>
              重置
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={handleExpandAll}>
              全部展开
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={handleCollapseAll}>
              全部收起
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="刷新部门树"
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
                  新建部门
                </Button>
              </PermissionGuard>
            </div>
          </form>
        }
        isPending={deptsQuery.isPending}
        isError={deptsQuery.isError}
        isEmpty={visibleRows.length === 0}
        loadingView={<LoadingView label="正在加载部门树..." />}
        errorView={
          <ErrorView
            title="加载部门树失败"
            message={errorMessage}
            requestId={requestId}
            onRetry={() => void deptsQuery.refetch()}
          />
        }
        emptyView={
          <EmptyView
            title="暂无匹配的部门"
            description="请尝试调整筛选条件，或点击右上角新建根部门。"
          />
        }
      >
        <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>部门名称</TableHead>
                    <TableHead className="w-24">排序</TableHead>
                    <TableHead className="w-24">状态</TableHead>
                    <TableHead>备注</TableHead>
                    <TableHead className="w-48">更新时间</TableHead>
                    {hasAnyRowAction ? <TableHead className="w-20 text-right">操作</TableHead> : null}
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
                                aria-label={isCollapsed ? `展开 ${node.name}` : `收起 ${node.name}`}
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
                            {node.status === 1 ? '启用' : '禁用'}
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
                                    aria-label={`操作 ${node.name}`}
                                  />
                                }
                              >
                                <MoreHorizontal className="size-4" aria-hidden="true" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {canCreate ? (
                                  <DropdownMenuItem onClick={() => openCreateChild(node)}>
                                    新增子部门
                                  </DropdownMenuItem>
                                ) : null}
                                {canUpdate ? (
                                  <DropdownMenuItem onClick={() => openEdit(node)}>
                                    编辑
                                  </DropdownMenuItem>
                                ) : null}
                                {canDelete ? (
                                  <>
                                    {canCreate || canUpdate ? <DropdownMenuSeparator /> : null}
                                    <DropdownMenuItem
                                      variant="destructive"
                                      onClick={() => setDeleteTarget(node)}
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
        title="确认删除部门"
        mutationKey={
          deleteTarget ? ['system', 'depts', 'delete', String(deleteTarget.id)] : ['system', 'depts', 'delete']
        }
        description={
          deleteTarget
            ? `确定永久删除部门「${deleteTarget.name}」吗？若该部门仍存在子部门或管理员归属，操作将被安全拦截。`
            : ''
        }
        confirmLabel="确认删除"
        successMessage="部门已删除"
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
