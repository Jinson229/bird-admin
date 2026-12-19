import {
  ChevronRight,
  ChevronsUpDown,
  FolderKanban,
  Laptop,
  LayoutDashboard,
  LogOut,
  Maximize,
  Minimize,
  Moon,
  Search,
  Sun,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import brandLogoUrl from '@/common/assets/icons/apple-touch-icon.png';
import { useAuth, type AuthMenuNode } from '@/common/auth/AuthProvider';
import { MenuIcon } from '@/common/components/MenuIcon';
import { notify } from '@/common/feedback/notify';
import { useFullscreen } from '@/common/hooks/use-fullscreen';
import { translateKeyStrict } from '@/common/i18n';
import { useLocale } from '@/common/i18n/I18nProvider';
import { LanguageSwitcher } from '@/common/i18n/LanguageSwitcher';
import { normalizeRoutePath } from '@/common/module/registry';
import type { ModuleRegistry } from '@/common/module/types';
import { resolveDisplayNavigationTree } from '@/common/navigation/displayMenus';
import { TabsBar } from '@/common/navigation/TabsBar';
import { useTabsOptional } from '@/common/navigation/TabsProvider';
import {
  GlobalSearchDialog,
  hasOpenExternalModalDialog,
  isApplePlatform,
} from '@/common/search/GlobalSearchDialog';
import {
  buildMenuSearchItems,
  canAccessRegisteredMenuPath,
  createMenuSearchProvider,
} from '@/common/search/menuSearch';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export interface AdminLayoutProps {
  registry: ModuleRegistry;
}

function getAvatarInitials(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') {
    return 'A';
  }
  return trimmed.slice(0, 2).toUpperCase();
}

/** 仅允许单斜杠开头的安全站内路径，阻止 // 或 /\ 等协议/主机跳转风险。 */
function resolveSafeMenuPath(routePath: string | null): string {
  if (
    !routePath ||
    !routePath.startsWith('/') ||
    routePath.startsWith('//') ||
    routePath.includes('\\')
  ) {
    return '/';
  }
  return routePath;
}

/** 判断指定菜单节点或其子孙是否命中当前路由路径，用于自动展开所属目录。 */
function containsActivePath(node: AuthMenuNode, pathname: string): boolean {
  const normalizedCurrent = normalizeRoutePath(pathname);
  if (node.type === 2 && node.routePath && normalizeRoutePath(node.routePath) === normalizedCurrent) {
    return true;
  }
  for (const child of node.children) {
    if (containsActivePath(child, normalizedCurrent)) {
      return true;
    }
  }
  return false;
}

/** 在动态菜单树中溯源当前路由路径的完整祖先标题链路（用于多级 Breadcrumb）。 */
export function findMenuBreadcrumbTrail(
  nodes: readonly AuthMenuNode[],
  pathname: string
): readonly string[] {
  const normalizedCurrent = normalizeRoutePath(pathname);
  for (const node of nodes) {
    if (node.type === 2 && node.routePath && normalizeRoutePath(node.routePath) === normalizedCurrent) {
      return [node.title];
    }
    if (node.children.length > 0) {
      const subTrail = findMenuBreadcrumbTrail(node.children, normalizedCurrent);
      if (subTrail.length > 0) {
        return [node.title, ...subTrail];
      }
    }
  }
  return [];
}

function DynamicMenuCollapsible({
  isActiveBranch,
  pathname,
  className,
  children,
}: {
  isActiveBranch: boolean;
  pathname: string;
  className: string;
  children: ReactNode;
}) {
  const [state, setState] = useState({ pathname, isActiveBranch, open: isActiveBranch });

  // 路由或菜单归属变化时展开当前目录，保留其他目录的手动展开状态。
  if (state.pathname !== pathname || state.isActiveBranch !== isActiveBranch) {
    setState({ pathname, isActiveBranch, open: state.open || isActiveBranch });
  }

  return (
    <Collapsible
      open={state.open}
      onOpenChange={(open) => setState({ pathname, isActiveBranch, open })}
      className={className}
    >
      {children}
    </Collapsible>
  );
}

function DynamicMenuSubBranch({
  node,
  pathname,
  onGuardedLinkClick,
}: {
  node: AuthMenuNode;
  pathname: string;
  onGuardedLinkClick?: (event: React.MouseEvent<HTMLElement>, targetPath: string) => void;
}) {
  if (node.type === 1) {
    const isActiveBranch = containsActivePath(node, pathname);
    return (
      <DynamicMenuCollapsible isActiveBranch={isActiveBranch} pathname={pathname} className="group/sub-collapsible">
        <SidebarMenuSubItem>
          <CollapsibleTrigger
            render={
              <SidebarMenuSubButton render={<button type="button" className="w-full text-left" />} />
            }
          >
            <MenuIcon name={node.icon} className="size-4" />
            <span>{node.title}</span>
            <ChevronRight
              className="ml-auto size-3.5 transition-transform duration-200 group-data-open/sub-collapsible:rotate-90"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub>
              {node.children.map((child) => (
                <DynamicMenuSubBranch
                  key={child.code}
                  node={child}
                  pathname={pathname}
                  onGuardedLinkClick={onGuardedLinkClick}
                />
              ))}
            </SidebarMenuSub>
          </CollapsibleContent>
        </SidebarMenuSubItem>
      </DynamicMenuCollapsible>
    );
  }

  const targetPath = resolveSafeMenuPath(node.routePath);
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        isActive={normalizeRoutePath(pathname) === normalizeRoutePath(targetPath)}
        render={
          <Link
            to={targetPath}
            onClick={(event) => onGuardedLinkClick?.(event, targetPath)}
          />
        }
      >
        <MenuIcon name={node.icon} className="size-4" />
        <span>{node.title}</span>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}

/**
 * 侧边栏图标收起态下的多级悬浮菜单内容：递归渲染子目录（DropdownMenuSub）与页面项，
 * 点击页面项走受提交锁保护的导航回调。
 */
function CollapsedMenuDropdownItems({
  nodes,
  pathname,
  onNavigateGuarded,
}: {
  nodes: readonly AuthMenuNode[];
  pathname: string;
  onNavigateGuarded: (targetPath: string) => void;
}) {
  return (
    <>
      {nodes.map((child) => {
        if (child.type === 1) {
          return (
            <DropdownMenuSub key={child.code}>
              <DropdownMenuSubTrigger>
                <MenuIcon name={child.icon} className="size-4" />
                <span>{child.title}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-44">
                <CollapsedMenuDropdownItems
                  nodes={child.children}
                  pathname={pathname}
                  onNavigateGuarded={onNavigateGuarded}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          );
        }

        const targetPath = resolveSafeMenuPath(child.routePath);
        const isCurrent = normalizeRoutePath(pathname) === normalizeRoutePath(targetPath);
        return (
          <DropdownMenuItem
            key={child.code}
            onClick={() => onNavigateGuarded(targetPath)}
            className={isCurrent ? 'bg-accent font-medium text-accent-foreground' : undefined}
          >
            <MenuIcon name={child.icon} className="size-4" />
            <span>{child.title}</span>
          </DropdownMenuItem>
        );
      })}
    </>
  );
}

function DynamicTopLevelMenuNode({
  node,
  pathname,
  onGuardedLinkClick,
  onNavigateGuarded,
}: {
  node: AuthMenuNode;
  pathname: string;
  onGuardedLinkClick?: (event: React.MouseEvent<HTMLElement>, targetPath: string) => void;
  onNavigateGuarded: (targetPath: string) => void;
}) {
  const { state, isMobile } = useSidebar();
  const isIconCollapsed = state === 'collapsed' && !isMobile;

  if (node.type === 1) {
    const isActiveBranch = containsActivePath(node, pathname);

    // 桌面侧边栏收起为图标模式时，目录节点改为右侧悬浮 DropdownMenu（同时支持鼠标悬停与点击），
    // 移除同侧 Tooltip 防止与右侧悬浮菜单重叠，保证子级与多级目录始终顺畅查看与打开
    if (isIconCollapsed) {
      return (
        <SidebarMenuItem>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              openOnHover
              delay={80}
              closeDelay={150}
              render={<SidebarMenuButton isActive={isActiveBranch} aria-label={node.title} />}
            >
              <MenuIcon name={node.icon} />
              <span>{node.title}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" sideOffset={8} className="min-w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{node.title}</DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <CollapsedMenuDropdownItems
                nodes={node.children}
                pathname={pathname}
                onNavigateGuarded={onNavigateGuarded}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      );
    }

    return (
      <DynamicMenuCollapsible isActiveBranch={isActiveBranch} pathname={pathname} className="group/collapsible">
        <SidebarMenuItem>
          <CollapsibleTrigger
            render={<SidebarMenuButton tooltip={node.title} />}
          >
            <MenuIcon name={node.icon} />
            <span>{node.title}</span>
            <ChevronRight
              className="ml-auto size-4 transition-transform duration-200 group-data-open/collapsible:rotate-90"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub>
              {node.children.map((child) => (
                <DynamicMenuSubBranch
                  key={child.code}
                  node={child}
                  pathname={pathname}
                  onGuardedLinkClick={onGuardedLinkClick}
                />
              ))}
            </SidebarMenuSub>
          </CollapsibleContent>
        </SidebarMenuItem>
      </DynamicMenuCollapsible>
    );
  }

  const targetPath = resolveSafeMenuPath(node.routePath);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={normalizeRoutePath(pathname) === normalizeRoutePath(targetPath)}
        tooltip={node.title}
        render={
          <Link
            to={targetPath}
            onClick={(event) => onGuardedLinkClick?.(event, targetPath)}
          />
        }
      >
        <MenuIcon name={node.icon} />
        <span>{node.title}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * 管理后台主布局壳层（shadcn/ui Dashboard 范式）：
 * - 优先消费认证载荷中的后端多级树形 menus（严格区分 menus: [] 与 undefined，仅在 undefined 时回退静态菜单）；
 * - 顶栏提供 SidebarTrigger、多级 Breadcrumb 与基于 next-themes 的三态主题切换菜单；
 * - 侧边栏底部 NavUser DropdownMenu 承载部门归属展示、模块注册表聚合账号操作与退出登录。
 */
export function AdminLayout({ registry }: AdminLayoutProps) {
  const { t } = useTranslation('common');
  const { locale } = useLocale();
  const { hasPermission, user, menusLocale, logout, sessionEpoch } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const { isFullscreen, toggleFullscreen } = useFullscreen();
  const location = useLocation();
  const navigate = useNavigate();
  const tabsCtx = useTabsOptional();
  const [openActionKey, setOpenActionKey] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [searchDialogState, setSearchDialogState] = useState<{ epoch: number; open: boolean }>({
    epoch: sessionEpoch,
    open: false,
  });

  const isSearchOpen = searchDialogState.epoch === sessionEpoch && searchDialogState.open;
  const setSearchOpen = useCallback(
    (nextOpen: boolean) => {
      setSearchDialogState({ epoch: sessionEpoch, open: nextOpen });
    },
    [sessionEpoch]
  );

  const normalizedPathname = normalizeRoutePath(location.pathname);
  const hasDynamicMenus = user?.menus !== undefined;
  // 侧边栏、面包屑、全局菜单搜索共用整棵导航展示树统一解析结果
  const displayDynamicMenus = useMemo(
    () =>
      resolveDisplayNavigationTree({
        menus: user?.menus,
        menusLocale,
        currentLocale: locale,
        registry,
      }),
    [user?.menus, menusLocale, locale, registry]
  );
  const dynamicMenus = useMemo(() => displayDynamicMenus ?? [], [displayDynamicMenus]);
  const staticMenus = useMemo(
    () => (hasDynamicMenus ? [] : registry.getAccessibleMenus(hasPermission)),
    [hasDynamicMenus, registry, hasPermission]
  );

  // 实时构建与侧边栏同源且经过路由注册与权限双重校验的菜单搜索源
  const menuSearchItems = useMemo(
    () =>
      buildMenuSearchItems({
        userMenus: displayDynamicMenus,
        staticMenus,
        routes: registry.routes,
        hasPermission,
        locale,
      }),
    [displayDynamicMenus, staticMenus, registry.routes, hasPermission, locale]
  );

  const accessibleSearchPaths = useMemo(
    () => new Set(menuSearchItems.map((item) => item.path)),
    [menuSearchItems]
  );

  const searchProviders = useMemo(
    () => [createMenuSearchProvider(menuSearchItems, locale)],
    [menuSearchItems, locale]
  );

  const canSelectSearchPath = useCallback(
    (path: string) =>
      accessibleSearchPaths.has(normalizeRoutePath(path)) &&
      canAccessRegisteredMenuPath({
        path,
        routes: registry.routes,
        hasPermission,
      }),
    [accessibleSearchPaths, registry.routes, hasPermission]
  );

  const shortcutHint = useMemo(() => (isApplePlatform() ? '⌘K' : 'Ctrl K'), []);

  // 全局 Ctrl+K / ⌘+K 快捷键监听：仅在后台壳层挂载时生效，防输入法组合态与已有模态弹窗叠加
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) {
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key.toLowerCase() !== 'k') {
        return;
      }

      if (isSearchOpen) {
        event.preventDefault();
        setSearchOpen(false);
        return;
      }

      if (hasOpenExternalModalDialog()) {
        return;
      }

      event.preventDefault();
      setSearchOpen(true);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isSearchOpen, setSearchOpen]);

  const breadcrumbTrail: readonly string[] = (() => {
    if (hasDynamicMenus) {
      const dynamicTrail = findMenuBreadcrumbTrail(dynamicMenus, normalizedPathname);
      if (dynamicTrail.length > 0) {
        return dynamicTrail;
      }
    } else {
      const matched = staticMenus.find(
        (item) => normalizeRoutePath(item.path) === normalizedPathname
      );
      if (matched) {
        const label =
          (matched.labelKey ? translateKeyStrict(matched.labelKey, locale) : null) ?? matched.label;
        return [label];
      }
    }
    if (normalizedPathname !== '/' && tabsCtx && tabsCtx.activeMeta.kind === 'protected') {
      return [tabsCtx.activeMeta.title];
    }
    return [];
  })();

  const guardedLinkClick = tabsCtx?.handleGuardedLinkClick;
  const handleNavigateGuarded = useCallback(
    (targetPath: string): boolean => {
      if (tabsCtx) {
        return tabsCtx.navigateGuarded(targetPath);
      }
      void navigate(targetPath);
      return true;
    },
    [tabsCtx, navigate]
  );

  const displayName = user
    ? user.nickname && user.nickname !== ''
      ? user.nickname
      : user.username
    : null;

  const handleToggleFullscreen = async () => {
    const result = await toggleFullscreen();
    if (!mountedRef.current) {
      return;
    }
    if (result === 'unsupported') {
      notify.warning(t('fullscreen.unsupported'), { id: 'fullscreen-status' });
    } else if (result === 'failed') {
      notify.warning(t('fullscreen.failed'), { id: 'fullscreen-status' });
    }
  };

  const handleLogout = () => {
    if (isLoggingOut) {
      return;
    }
    setIsLoggingOut(true);
    // logout() 会同步清空本地会话、递增 sessionEpoch 并立即触发服务端吊销请求；
    // 提示与跳转随本地退出同步执行，严禁在慢登出请求返回后再触发，防止串入后续新登录会话。
    notify.success(t('nav.logoutSuccess'), { id: 'auth-logout' });
    void logout().finally(() => {
      if (mountedRef.current) {
        setIsLoggingOut(false);
      }
    });
    void navigate('/login', { replace: true });
  };

  const resolveStaticLabel = (label: string, labelKey?: string): string => {
    if (labelKey) {
      const translated = translateKeyStrict(labelKey, locale);
      if (translated) {
        return translated;
      }
    }
    return label;
  };

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                size="lg"
                render={<Link to="/" onClick={(event) => guardedLinkClick?.(event, '/')} />}
              >
                <img
                  src={brandLogoUrl}
                  alt=""
                  aria-hidden="true"
                  className="aspect-square size-8 shrink-0 rounded-lg object-cover"
                />
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">bird-admin</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {t('brand.subtitle')}
                  </span>
                </div>
                <Badge variant="secondary" className="ml-auto group-data-[collapsible=icon]:hidden">
                  v0.1
                </Badge>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>

        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu aria-label={t('nav.mainNavigation')}>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={normalizedPathname === '/'}
                    tooltip={t('nav.dashboard')}
                    render={<Link to="/" onClick={(event) => guardedLinkClick?.(event, '/')} />}
                  >
                    <LayoutDashboard aria-hidden="true" />
                    <span>{t('nav.dashboard')}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>

                {hasDynamicMenus
                  ? dynamicMenus.map((node) => (
                      <DynamicTopLevelMenuNode
                        key={node.code}
                        node={node}
                        pathname={normalizedPathname}
                        onGuardedLinkClick={guardedLinkClick}
                        onNavigateGuarded={handleNavigateGuarded}
                      />
                    ))
                  : staticMenus.map((item) => {
                      const itemLabel = resolveStaticLabel(item.label, item.labelKey);
                      return (
                        <SidebarMenuItem key={item.key}>
                          <SidebarMenuButton
                            isActive={normalizedPathname === normalizeRoutePath(item.path)}
                            tooltip={itemLabel}
                            render={
                              <Link
                                to={item.path}
                                onClick={(event) => guardedLinkClick?.(event, item.path)}
                              />
                            }
                          >
                            <FolderKanban aria-hidden="true" />
                            <span>{itemLabel}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      );
                    })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        {user || registry.accountActions.length > 0 ? (
          <SidebarFooter>
            <SidebarMenu>
              <SidebarMenuItem>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <SidebarMenuButton
                        size="lg"
                        aria-label={t('nav.accountMenu')}
                        className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
                      />
                    }
                  >
                    <Avatar className="size-8 rounded-lg">
                      <AvatarFallback className="rounded-lg">
                        {getAvatarInitials(displayName ?? 'Admin')}
                      </AvatarFallback>
                    </Avatar>
                    <div className="grid flex-1 text-left text-sm leading-tight">
                      <span className="truncate font-medium">
                        {displayName ?? t('nav.currentAccount')}
                      </span>
                      {user ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {user.deptName ? `${user.username} · ${user.deptName}` : user.username}
                        </span>
                      ) : null}
                    </div>
                    {user?.isSuperAdmin ? (
                      <Badge variant="secondary" className="group-data-[collapsible=icon]:hidden">
                        {t('nav.superAdmin')}
                      </Badge>
                    ) : null}
                    <ChevronsUpDown className="ml-auto size-4" aria-hidden="true" />
                  </DropdownMenuTrigger>

                  <DropdownMenuContent side="top" align="end" className="min-w-56 rounded-lg">
                    {displayName ? (
                      <DropdownMenuGroup>
                        <DropdownMenuLabel className="flex items-center justify-between gap-2 font-normal">
                          <div className="flex flex-col">
                            <span className="font-medium text-foreground">{displayName}</span>
                            {user ? (
                              <span className="text-xs text-muted-foreground">{user.username}</span>
                            ) : null}
                            {user?.deptName ? (
                              <span className="text-xs text-muted-foreground">
                                {t('nav.deptPrefix', { name: user.deptName })}
                              </span>
                            ) : null}
                          </div>
                          {user?.isSuperAdmin ? (
                            <Badge variant="secondary">{t('nav.superAdmin')}</Badge>
                          ) : null}
                        </DropdownMenuLabel>
                      </DropdownMenuGroup>
                    ) : null}

                    {registry.accountActions.length > 0 ? (
                      <>
                        {displayName ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuGroup>
                          {registry.accountActions.map((action) => (
                            <DropdownMenuItem
                              key={action.key}
                              onClick={() => {
                                if ('to' in action && typeof action.to === 'string') {
                                  handleNavigateGuarded(action.to);
                                  return;
                                }
                                setOpenActionKey(action.key);
                              }}
                            >
                              {action.icon ? (
                                <MenuIcon name={action.icon} className="size-4" />
                              ) : null}
                              <span>{resolveStaticLabel(action.label, action.labelKey)}</span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuGroup>
                      </>
                    ) : null}

                    {user ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={isLoggingOut}
                          onClick={handleLogout}
                        >
                          <LogOut aria-hidden="true" />
                          <span>{t('nav.logout')}</span>
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        ) : null}

        <SidebarRail />
      </Sidebar>

      <SidebarInset className="h-svh overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <SidebarTrigger className="-ml-1" aria-label={t('nav.toggleSidebar')} />
            <Separator orientation="vertical" className="mr-2 data-vertical:h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                {breadcrumbTrail.length > 0 ? (
                  <>
                    <BreadcrumbItem className="hidden md:block">
                      <BreadcrumbLink
                        render={<Link to="/" onClick={(event) => guardedLinkClick?.(event, '/')} />}
                      >
                        {t('nav.dashboard')}
                      </BreadcrumbLink>
                    </BreadcrumbItem>
                    {breadcrumbTrail.map((crumb, idx) => {
                      const isLast = idx === breadcrumbTrail.length - 1;
                      return (
                        <Fragment key={`${crumb}-${String(idx)}`}>
                          <BreadcrumbSeparator className="hidden md:block" />
                          <BreadcrumbItem>
                            {isLast ? (
                              <BreadcrumbPage>{crumb}</BreadcrumbPage>
                            ) : (
                              <span className="text-muted-foreground">{crumb}</span>
                            )}
                          </BreadcrumbItem>
                        </Fragment>
                      );
                    })}
                  </>
                ) : (
                  <BreadcrumbItem>
                    <BreadcrumbPage>{t('nav.dashboard')}</BreadcrumbPage>
                  </BreadcrumbItem>
                )}
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t('search.triggerAria')}
              onClick={() => setSearchOpen(true)}
              className="mr-0.5 h-8 gap-2 px-2 text-muted-foreground hover:text-foreground sm:w-52 sm:justify-between sm:px-2.5"
            >
              <span className="inline-flex items-center gap-2">
                <Search className="size-4 shrink-0" aria-hidden="true" />
                <span className="hidden text-xs sm:inline">{t('search.triggerPlaceholder')}</span>
              </span>
              <Kbd className="hidden sm:inline-flex">{shortcutHint}</Kbd>
            </Button>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-slot="fullscreen-trigger"
                    aria-label={isFullscreen ? t('fullscreen.exit') : t('fullscreen.enter')}
                    aria-pressed={isFullscreen}
                    onClick={() => void handleToggleFullscreen()}
                  />
                }
              >
                {isFullscreen ? (
                  <Minimize className="size-4" aria-hidden="true" />
                ) : (
                  <Maximize className="size-4" aria-hidden="true" />
                )}
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {isFullscreen ? t('fullscreen.exit') : t('fullscreen.enterTooltip')}
              </TooltipContent>
            </Tooltip>

            <LanguageSwitcher />

            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('theme.switchLabel')}
                  />
                }
              >
                {resolvedTheme === 'dark' ? (
                  <Sun className="size-4" aria-hidden="true" />
                ) : (
                  <Moon className="size-4" aria-hidden="true" />
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setTheme('light')}>
                  <Sun aria-hidden="true" />
                  <span>{t('theme.light')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTheme('dark')}>
                  <Moon aria-hidden="true" />
                  <span>{t('theme.dark')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTheme('system')}>
                  <Laptop aria-hidden="true" />
                  <span>{t('theme.system')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <TabsBar />

        <main
          ref={tabsCtx?.bindScrollContainer}
          data-slot="admin-main-scroll"
          className="flex-1 overflow-y-auto px-6 pt-3 pb-6"
        >
          <Outlet />
        </main>
      </SidebarInset>

      <GlobalSearchDialog
        open={isSearchOpen}
        sessionEpoch={sessionEpoch}
        providers={searchProviders}
        onOpenChange={setSearchOpen}
        canSelectPath={canSelectSearchPath}
        onSelectPath={handleNavigateGuarded}
      />

      {registry.accountActions.map((action) =>
        action.renderDialog ? (
          <div key={action.key}>
            {action.renderDialog({
              open: openActionKey === action.key,
              onOpenChange: (nextOpen) => {
                setOpenActionKey(nextOpen ? action.key : null);
              },
            })}
          </div>
        ) : null
      )}
    </SidebarProvider>
  );
}
