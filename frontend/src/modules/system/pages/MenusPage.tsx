import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  WandSparkles,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useAuth } from '@/common/auth/AuthProvider';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { DataTableCard } from '@/common/components/DataTableCard';
import { MenuIcon } from '@/common/components/MenuIcon';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { notify } from '@/common/feedback/notify';
import { useManualRefetch } from '@/common/hooks/use-manual-refetch';
import { ApiError } from '@/common/http/errors';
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
import {
  deleteSystemMenu,
  listSystemMenuPermissionOptions,
  listSystemMenus,
} from '../api/menus';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { MenuFormDialog } from '../components/MenuFormDialog';
import { SyncMenusDialog } from '../components/SyncMenusDialog';
import type { MenuListQuery, MenuTreeNode } from '../types';

type StatusFilterValue = 'all' | '1' | '0';
type TypeFilterValue = 'all' | '1' | '2' | '3';

const STATUS_FILTER_ITEMS: Record<StatusFilterValue, string> = {
  all: '全部状态',
  '1': '启用',
  '0': '禁用',
};

const TYPE_FILTER_ITEMS: Record<TypeFilterValue, string> = {
  all: '全部类型',
  '1': '目录',
  '2': '页面菜单',
  '3': '按钮',
};

interface FlattenedMenuRow {
  node: MenuTreeNode;
  depth: number;
  hasChildren: boolean;
}

function collectExpandableMenuIds(nodes: readonly MenuTreeNode[]): string[] {
  const ids: string[] = [];
  for (const node of nodes) {
    if (node.children.length > 0) {
      ids.push(String(node.id));
      ids.push(...collectExpandableMenuIds(node.children));
    }
  }
  return ids;
}

function flattenVisibleMenuRows(
  nodes: readonly MenuTreeNode[],
  collapsedIds: ReadonlySet<string>,
  depth = 0
): FlattenedMenuRow[] {
  const rows: FlattenedMenuRow[] = [];
  for (const node of nodes) {
    const id = String(node.id);
    const hasChildren = node.children.length > 0;
    rows.push({ node, depth, hasChildren });
    if (hasChildren && !collapsedIds.has(id)) {
      rows.push(...flattenVisibleMenuRows(node.children, collapsedIds, depth + 1));
    }
  }
  return rows;
}

function getTypeLabel(type: number): string {
  if (type === 1) {
    return '目录';
  }
  if (type === 2) {
    return '页面菜单';
  }
  return '按钮';
}

interface MenusPagePersistedState {
  readonly titleInput: string;
  readonly statusInput: StatusFilterValue;
  readonly typeInput: TypeFilterValue;
  readonly appliedQuery: MenuListQuery;
  readonly collapsedIds: readonly string[];
}

function createInitialMenusPageState(): MenusPagePersistedState {
  return {
    titleInput: '',
    statusInput: 'all',
    typeInput: 'all',
    appliedQuery: {},
    collapsedIds: [],
  };
}

/**
 * 动态菜单与权限节点管理页面：
 * - 非分页树形表格展示目录/页面菜单/按钮层级、图标、路由路径与绑定权限码（按标签实例保存与恢复）；
 * - 消费 GET /api/v1/system/menus/permission-options 提供下拉权限选择，无需手填技术权限码；
 * - 写操作成功后自动刷新菜单树并调用 refreshUser() 同步侧边栏，刷新失败时保留已保存态并弹非阻塞告警。
 */
export function MenusPage() {
  const { user, hasPermission, refreshUser } = useAuth();
  const queryClient = useQueryClient();

  const [pageState, setPageState] = useTabPageState('/system/menus', createInitialMenusPageState);
  const { titleInput, statusInput, typeInput, appliedQuery } = pageState;
  const collapsedIds = useMemo(() => new Set(pageState.collapsedIds), [pageState.collapsedIds]);

  const setTitleInput = (val: string) => setPageState((prev) => ({ ...prev, titleInput: val }));
  const setStatusInput = (val: StatusFilterValue) =>
    setPageState((prev) => ({ ...prev, statusInput: val }));
  const setTypeInput = (val: TypeFilterValue) =>
    setPageState((prev) => ({ ...prev, typeInput: val }));
  const setAppliedQuery = (val: MenuListQuery) =>
    setPageState((prev) => ({ ...prev, appliedQuery: val }));
  const setCollapsedIds = (updater: Set<string> | ((prev: Set<string>) => Set<string>)) =>
    setPageState((prev) => {
      const prevSet = new Set(prev.collapsedIds);
      const nextSet = typeof updater === 'function' ? updater(prevSet) : updater;
      return { ...prev, collapsedIds: Array.from(nextSet) };
    });

  const [formOpen, setFormOpen] = useState(false);
  const [syncDialogOpen, setSyncDialogOpen] = useState(false);
  const [editingMenu, setEditingMenu] = useState<MenuTreeNode | null>(null);
  const [defaultParent, setDefaultParent] = useState<MenuTreeNode | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MenuTreeNode | null>(null);

  const menusQueryKey = ['system', 'menus', appliedQuery] as const;

  const menusQuery = useQuery({
    queryKey: menusQueryKey,
    queryFn: ({ signal }) => listSystemMenus(appliedQuery, signal),
  });

  const handleManualRefresh = useManualRefetch(menusQuery.refetch, {
    queryKey: menusQueryKey,
    id: 'refresh-menus',
    successMessage: '菜单树已刷新',
    errorMessage: '刷新菜单树失败',
  });

  useRestoreTabScroll('/system/menus', !menusQuery.isPending);

  const fullTreeQuery = useQuery({
    queryKey: ['system', 'menus', 'full-tree'],
    queryFn: ({ signal }) => listSystemMenus({}, signal),
  });

  const permissionOptionsQuery = useQuery({
    queryKey: ['system', 'menus', 'permission-options'],
    queryFn: ({ signal }) => listSystemMenuPermissionOptions(signal),
  });

  const menuNodes = useMemo(
    () => (Array.isArray(menusQuery.data) ? menusQuery.data : []),
    [menusQuery.data]
  );
  const fullTree = useMemo(
    () => (Array.isArray(fullTreeQuery.data) ? fullTreeQuery.data : menuNodes),
    [fullTreeQuery.data, menuNodes]
  );
  const permissionOptions = useMemo(
    () => (Array.isArray(permissionOptionsQuery.data) ? permissionOptionsQuery.data : []),
    [permissionOptionsQuery.data]
  );

  const visibleRows = useMemo(
    () => flattenVisibleMenuRows(menuNodes, collapsedIds),
    [menuNodes, collapsedIds]
  );

  const canCreate = Boolean(user?.isSuperAdmin) && hasPermission('system:menu:create');
  const canUpdate = hasPermission('system:menu:update');
  const canDelete = Boolean(user?.isSuperAdmin) && hasPermission('system:menu:delete');
  const hasAnyRowAction = canCreate || canUpdate || canDelete;

  const syncNavigationAfterMenuMutation = () => {
    void queryClient.invalidateQueries({ queryKey: ['system', 'menus'] });
    void refreshUser().catch(() => {
      notify.warning('菜单已保存，但刷新侧边栏导航失败，请手动刷新页面。');
    });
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

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAppliedQuery({
      title: titleInput.trim() || undefined,
      status: statusInput === 'all' ? undefined : statusInput,
      type: typeInput === 'all' ? undefined : typeInput,
    });
  };

  const handleReset = () => {
    setTitleInput('');
    setStatusInput('all');
    setTypeInput('all');
    setAppliedQuery({});
  };

  const openCreateRoot = () => {
    setEditingMenu(null);
    setDefaultParent(null);
    setFormOpen(true);
  };

  const openCreateChild = (parent: MenuTreeNode) => {
    setEditingMenu(null);
    setDefaultParent(parent);
    setFormOpen(true);
  };

  const openEdit = (menu: MenuTreeNode) => {
    setEditingMenu(menu);
    setDefaultParent(null);
    setFormOpen(true);
  };

  const requestId = menusQuery.error instanceof ApiError ? menusQuery.error.requestId : null;
  const errorMessage =
    menusQuery.error instanceof Error ? menusQuery.error.message : '加载菜单树失败，请稍后重试。';

  return (
    <div className="space-y-4">
      <DataTableCard
        toolbar={
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
            <ClearableInput
              aria-label="按菜单标题筛选"
              placeholder="菜单标题"
              clearLabel="清除菜单标题筛选"
              wrapperClassName="w-44"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
            />
            <ClearableSelect
              hasValue={typeInput !== 'all'}
              clearLabel="清除类型筛选"
              onClear={() => setTypeInput('all')}
            >
              <Select
                items={TYPE_FILTER_ITEMS}
                value={typeInput}
                onValueChange={(val) => {
                  if (val === 'all' || val === '1' || val === '2' || val === '3') {
                    setTypeInput(val);
                  }
                }}
              >
                <SelectTrigger aria-label="按类型筛选" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部类型</SelectItem>
                  <SelectItem value="1">目录</SelectItem>
                  <SelectItem value="2">页面菜单</SelectItem>
                  <SelectItem value="3">按钮</SelectItem>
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
              size="sm"
              onClick={() => setCollapsedIds(new Set())}
            >
              全部展开
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCollapsedIds(new Set(collectExpandableMenuIds(menuNodes)))}
            >
              全部收起
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="刷新菜单树"
                onClick={() => void handleManualRefresh()}
                disabled={menusQuery.isFetching}
              >
                <RefreshCw
                  className={menusQuery.isFetching ? 'size-4 animate-spin' : 'size-4'}
                  aria-hidden="true"
                />
              </Button>
              {user?.isSuperAdmin ? <PermissionGuard code="system:menu:sync">
                <Button type="button" variant="outline" onClick={() => setSyncDialogOpen(true)}>
                  <WandSparkles aria-hidden="true" />
                  一键同步菜单
                </Button>
              </PermissionGuard> : null}
              {canCreate ? <PermissionGuard code="system:menu:create">
                <Button type="button" onClick={openCreateRoot}>
                  <Plus aria-hidden="true" />
                  新建菜单
                </Button>
              </PermissionGuard> : null}
            </div>
          </form>
        }
        isPending={menusQuery.isPending}
        isError={menusQuery.isError}
        isEmpty={visibleRows.length === 0}
        loadingView={<LoadingView label="正在加载菜单树..." />}
        errorView={
          <ErrorView
            title="加载菜单树失败"
            message={errorMessage}
            requestId={requestId}
            onRetry={() => void menusQuery.refetch()}
          />
        }
        emptyView={
          <EmptyView
            title="暂无匹配的菜单节点"
            description="请调整筛选条件，或点击「一键同步菜单」生成默认菜单。"
          />
        }
      >
        <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>标题</TableHead>
                    <TableHead className="w-24">类型</TableHead>
                    <TableHead>标识 (code)</TableHead>
                    <TableHead>路由路径</TableHead>
                    <TableHead>权限码</TableHead>
                    <TableHead className="w-20">排序</TableHead>
                    <TableHead className="w-20">显隐</TableHead>
                    <TableHead className="w-20">状态</TableHead>
                    {hasAnyRowAction ? <TableHead className="w-20 text-right">操作</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleRows.map(({ node, depth, hasChildren }) => {
                    const id = String(node.id);
                    const isCollapsed = collapsedIds.has(id);
                    const canAddChild = canCreate && node.type !== 3;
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
                                aria-label={isCollapsed ? `展开 ${node.title}` : `收起 ${node.title}`}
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
                            {node.type !== 3 && node.icon ? (
                              <MenuIcon name={node.icon} className="size-4 text-muted-foreground" />
                            ) : null}
                            <span>{node.title}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              node.type === 1
                                ? 'outline'
                                : node.type === 2
                                  ? 'default'
                                  : 'secondary'
                            }
                          >
                            {getTypeLabel(node.type)}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {node.code}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {node.route_path ?? '—'}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {node.permission_code ?? '—'}
                        </TableCell>
                        <TableCell>{node.sort}</TableCell>
                        <TableCell>
                          {node.type === 3 ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : (
                            <Badge variant={node.visible ? 'outline' : 'secondary'}>
                              {node.visible ? '显示' : '隐藏'}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant={node.status === 1 ? 'default' : 'destructive'}>
                            {node.status === 1 ? '启用' : '禁用'}
                          </Badge>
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
                                    aria-label={`操作 ${node.title}`}
                                  />
                                }
                              >
                                <MoreHorizontal className="size-4" aria-hidden="true" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {canAddChild ? (
                                  <DropdownMenuItem onClick={() => openCreateChild(node)}>
                                    {node.type === 2 ? '新增按钮' : '新增子节点'}
                                  </DropdownMenuItem>
                                ) : null}
                                {canUpdate ? (
                                  <DropdownMenuItem onClick={() => openEdit(node)}>
                                    编辑
                                  </DropdownMenuItem>
                                ) : null}
                                {canDelete ? (
                                  <>
                                    {canAddChild || canUpdate ? <DropdownMenuSeparator /> : null}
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

      <MenuFormDialog
        open={formOpen}
        editingMenu={editingMenu}
        defaultParent={defaultParent}
        menuTree={fullTree}
        permissionOptions={permissionOptions}
        canManageAuthorization={Boolean(user?.isSuperAdmin)}
        onOpenChange={setFormOpen}
        onSaved={syncNavigationAfterMenuMutation}
      />

      <SyncMenusDialog
        open={syncDialogOpen}
        onOpenChange={setSyncDialogOpen}
        onSynced={syncNavigationAfterMenuMutation}
      />

      <ConfirmActionDialog
        open={deleteTarget !== null}
        title="确认删除菜单节点"
        mutationKey={
          deleteTarget ? ['system', 'menus', 'delete', String(deleteTarget.id)] : ['system', 'menus', 'delete']
        }
        description={
          deleteTarget
            ? `确定永久删除「${deleteTarget.title} (${deleteTarget.code})」吗？若存在子节点将被拦截；若为模块声明节点，后续执行 system:sync-menus 会自动重建（长期隐藏请改显隐或停用）。`
            : ''
        }
        confirmLabel="确认删除"
        successMessage="菜单节点已删除"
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
          await deleteSystemMenu(deleteTarget.id);
          syncNavigationAfterMenuMutation();
        }}
      />
    </div>
  );
}
