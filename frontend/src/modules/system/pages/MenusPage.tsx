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
import { useTranslation } from 'react-i18next';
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
  const { t } = useTranslation(['system', 'common']);
  const { locale } = useLocale();
  const { user, hasPermission, refreshUser } = useAuth();
  const queryClient = useQueryClient();

  const statusFilterItems = useMemo<Record<StatusFilterValue, string>>(
    () => ({
      all: t('system:menus.filters.allStatus'),
      '1': t('system:menus.filters.enabled'),
      '0': t('system:menus.filters.disabled'),
    }),
    [t]
  );

  const typeFilterItems = useMemo<Record<TypeFilterValue, string>>(
    () => ({
      all: t('system:menus.types.all'),
      '1': t('system:menus.types.1'),
      '2': t('system:menus.types.2'),
      '3': t('system:menus.types.3'),
    }),
    [t]
  );

  const getLocalizedTypeLabel = (type: number): string => {
    if (type === 1) {
      return t('system:menus.types.1');
    }
    if (type === 2) {
      return t('system:menus.types.2');
    }
    return t('system:menus.types.3');
  };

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

  // 菜单树响应随语言返回不同 display_title，将 locale 纳入 queryKey 隔离在途旧语言请求，写操作仍用 ['system', 'menus'] 前缀失效
  const menusQueryKey = ['system', 'menus', 'tree', locale, appliedQuery] as const;

  const menusQuery = useQuery({
    queryKey: menusQueryKey,
    queryFn: ({ signal }) => listSystemMenus(appliedQuery, signal),
  });

  const handleManualRefresh = useManualRefetch(menusQuery.refetch, {
    queryKey: menusQueryKey,
    id: 'refresh-menus',
    successMessage: t('common:actions.refresh'),
    errorMessage: t('system:menus.table.loadErrorTitle'),
  });

  useRestoreTabScroll('/system/menus', !menusQuery.isPending);

  const fullTreeQuery = useQuery({
    queryKey: ['system', 'menus', 'full-tree', locale],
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
    void queryClient.invalidateQueries({ queryKey: ['system', 'roles', 'grant-options'] });
    void refreshUser().catch(() => {
      notify.warning(t('system:menus.toasts.refreshNavFailed'));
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
    menusQuery.error instanceof Error
      ? menusQuery.error.message
      : t('system:menus.table.loadErrorTitle');

  return (
    <div className="space-y-4">
      <DataTableCard
        toolbar={
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
            <ClearableInput
              aria-label={t('system:menus.filters.titleAria')}
              placeholder={t('system:menus.filters.titlePlaceholder')}
              clearLabel={t('system:menus.filters.clearTitle')}
              wrapperClassName="w-44"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
            />
            <ClearableSelect
              hasValue={typeInput !== 'all'}
              clearLabel={t('system:menus.filters.clearType')}
              onClear={() => setTypeInput('all')}
            >
              <Select
                items={typeFilterItems}
                value={typeInput}
                onValueChange={(val) => {
                  if (val === 'all' || val === '1' || val === '2' || val === '3') {
                    setTypeInput(val);
                  }
                }}
              >
                <SelectTrigger aria-label={t('system:menus.filters.typeAria')} className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('system:menus.types.all')}</SelectItem>
                  <SelectItem value="1">{t('system:menus.types.1')}</SelectItem>
                  <SelectItem value="2">{t('system:menus.types.2')}</SelectItem>
                  <SelectItem value="3">{t('system:menus.types.3')}</SelectItem>
                </SelectContent>
              </Select>
            </ClearableSelect>
            <ClearableSelect
              hasValue={statusInput !== 'all'}
              clearLabel={t('system:menus.filters.clearStatus')}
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
                <SelectTrigger aria-label={t('system:menus.filters.statusAria')} className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('system:menus.filters.allStatus')}</SelectItem>
                  <SelectItem value="1">{t('system:menus.filters.enabled')}</SelectItem>
                  <SelectItem value="0">{t('system:menus.filters.disabled')}</SelectItem>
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
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCollapsedIds(new Set())}
            >
              {t('common:actions.expandAll')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCollapsedIds(new Set(collectExpandableMenuIds(menuNodes)))}
            >
              {t('common:actions.collapseAll')}
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('common:actions.refresh')}
                onClick={() => void handleManualRefresh()}
                disabled={menusQuery.isFetching}
              >
                <RefreshCw
                  className={menusQuery.isFetching ? 'size-4 animate-spin' : 'size-4'}
                  aria-hidden="true"
                />
              </Button>
              {user?.isSuperAdmin ? (
                <PermissionGuard code="system:menu:sync">
                  <Button type="button" variant="outline" onClick={() => setSyncDialogOpen(true)}>
                    <WandSparkles aria-hidden="true" />
                    {t('system:menus.actions.sync')}
                  </Button>
                </PermissionGuard>
              ) : null}
              {canCreate ? (
                <PermissionGuard code="system:menu:create">
                  <Button type="button" onClick={openCreateRoot}>
                    <Plus aria-hidden="true" />
                    {t('system:menus.actions.create')}
                  </Button>
                </PermissionGuard>
              ) : null}
            </div>
          </form>
        }
        isPending={menusQuery.isPending}
        isError={menusQuery.isError}
        isEmpty={visibleRows.length === 0}
        loadingView={<LoadingView label={t('common:states.loading')} />}
        errorView={
          <ErrorView
            title={t('system:menus.table.loadErrorTitle')}
            message={errorMessage}
            requestId={requestId}
            onRetry={() => void menusQuery.refetch()}
          />
        }
        emptyView={
          <EmptyView
            title={t('system:menus.table.emptyTitle')}
            description={t('system:menus.table.emptyDescription')}
          />
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('system:menus.table.title')}</TableHead>
              <TableHead className="w-24">{t('system:menus.table.type')}</TableHead>
              <TableHead>{t('system:menus.table.code')}</TableHead>
              <TableHead>{t('system:menus.table.routePath')}</TableHead>
              <TableHead>{t('system:menus.table.permissionCode')}</TableHead>
              <TableHead className="w-20">{t('system:menus.table.sort')}</TableHead>
              <TableHead className="w-20">{t('system:menus.table.visible')}</TableHead>
              <TableHead className="w-20">{t('system:menus.table.status')}</TableHead>
              {hasAnyRowAction ? (
                <TableHead className="w-20 text-right">{t('system:menus.table.actions')}</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map(({ node, depth, hasChildren }) => {
              const id = String(node.id);
              const isCollapsed = collapsedIds.has(id);
              const canAddChild = canCreate && node.type !== 3;
              const displayTitle = node.display_title ?? node.title;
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
                              ? t('system:menus.actions.expandRow', { title: displayTitle })
                              : t('system:menus.actions.collapseRow', { title: displayTitle })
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
                      {node.type !== 3 && node.icon ? (
                        <MenuIcon name={node.icon} className="size-4 text-muted-foreground" />
                      ) : null}
                      <span>{displayTitle}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        node.type === 1 ? 'outline' : node.type === 2 ? 'default' : 'secondary'
                      }
                    >
                      {getLocalizedTypeLabel(node.type)}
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
                        {node.visible
                          ? t('system:menus.table.visibleShown')
                          : t('system:menus.table.visibleHidden')}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={node.status === 1 ? 'default' : 'destructive'}>
                      {node.status === 1
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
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
                              aria-label={t('system:menus.actions.moreAria', {
                                title: displayTitle,
                              })}
                            />
                          }
                        >
                          <MoreHorizontal className="size-4" aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {canAddChild ? (
                            <DropdownMenuItem onClick={() => openCreateChild(node)}>
                              {node.type === 2
                                ? t('system:menus.actions.createButton')
                                : t('system:menus.actions.createChild')}
                            </DropdownMenuItem>
                          ) : null}
                          {canUpdate ? (
                            <DropdownMenuItem onClick={() => openEdit(node)}>
                              {t('system:menus.actions.edit')}
                            </DropdownMenuItem>
                          ) : null}
                          {canDelete ? (
                            <>
                              {canAddChild || canUpdate ? <DropdownMenuSeparator /> : null}
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() => setDeleteTarget(node)}
                              >
                                {t('system:menus.actions.delete')}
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
        title={t('system:menus.confirm.deleteTitle')}
        mutationKey={
          deleteTarget
            ? ['system', 'menus', 'delete', String(deleteTarget.id)]
            : ['system', 'menus', 'delete']
        }
        description={
          deleteTarget
            ? t('system:menus.confirm.deleteDescription', {
                title: deleteTarget.display_title ?? deleteTarget.title,
                code: deleteTarget.code,
              })
            : ''
        }
        confirmLabel={t('system:menus.confirm.deleteConfirm')}
        successMessage={t('system:menus.toasts.deleted')}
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
