import {
  ChevronRight,
  ChevronsUpDown,
  FolderKanban,
  Laptop,
  LayoutDashboard,
  LogOut,
  Moon,
  Shield,
  Sun,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { Fragment, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth, type AuthMenuNode } from '@/common/auth/AuthProvider';
import { MenuIcon } from '@/common/components/MenuIcon';
import type { ModuleRegistry } from '@/common/module/types';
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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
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
} from '@/components/ui/sidebar';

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
  if (node.type === 2 && node.routePath === pathname) {
    return true;
  }
  for (const child of node.children) {
    if (containsActivePath(child, pathname)) {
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
  for (const node of nodes) {
    if (node.type === 2 && node.routePath === pathname) {
      return [node.title];
    }
    if (node.children.length > 0) {
      const subTrail = findMenuBreadcrumbTrail(node.children, pathname);
      if (subTrail.length > 0) {
        return [node.title, ...subTrail];
      }
    }
  }
  return [];
}

function DynamicMenuSubBranch({
  node,
  pathname,
}: {
  node: AuthMenuNode;
  pathname: string;
}) {
  if (node.type === 1) {
    const isActiveBranch = containsActivePath(node, pathname);
    return (
      <Collapsible defaultOpen={isActiveBranch} className="group/sub-collapsible">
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
                <DynamicMenuSubBranch key={child.code} node={child} pathname={pathname} />
              ))}
            </SidebarMenuSub>
          </CollapsibleContent>
        </SidebarMenuSubItem>
      </Collapsible>
    );
  }

  const targetPath = resolveSafeMenuPath(node.routePath);
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton isActive={pathname === targetPath} render={<Link to={targetPath} />}>
        <MenuIcon name={node.icon} className="size-4" />
        <span>{node.title}</span>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}

function DynamicTopLevelMenuNode({
  node,
  pathname,
}: {
  node: AuthMenuNode;
  pathname: string;
}) {
  if (node.type === 1) {
    const isActiveBranch = containsActivePath(node, pathname);
    return (
      <Collapsible defaultOpen={isActiveBranch} className="group/collapsible">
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
                <DynamicMenuSubBranch key={child.code} node={child} pathname={pathname} />
              ))}
            </SidebarMenuSub>
          </CollapsibleContent>
        </SidebarMenuItem>
      </Collapsible>
    );
  }

  const targetPath = resolveSafeMenuPath(node.routePath);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={pathname === targetPath}
        tooltip={node.title}
        render={<Link to={targetPath} />}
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
  const { hasPermission, user, logout } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [openActionKey, setOpenActionKey] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const hasDynamicMenus = user?.menus !== undefined;
  const dynamicMenus = user?.menus ?? [];
  const staticMenus = hasDynamicMenus ? [] : registry.getAccessibleMenus(hasPermission);

  const breadcrumbTrail: readonly string[] = hasDynamicMenus
    ? findMenuBreadcrumbTrail(dynamicMenus, location.pathname)
    : (() => {
        const matched = staticMenus.find((item) => item.path === location.pathname);
        return matched ? [matched.label] : [];
      })();

  const displayName = user
    ? user.nickname && user.nickname !== ''
      ? user.nickname
      : user.username
    : null;

  const handleLogout = async () => {
    if (isLoggingOut) {
      return;
    }
    setIsLoggingOut(true);
    try {
      await logout();
      void navigate('/login', { replace: true });
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" render={<Link to="/" />}>
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <Shield className="size-4" aria-hidden="true" />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">bird-admin</span>
                  <span className="truncate text-xs text-muted-foreground">模块化管理后台</span>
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
            <SidebarGroupLabel>导航菜单</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu aria-label="主导航">
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={location.pathname === '/'}
                    tooltip="控制台"
                    render={<Link to="/" />}
                  >
                    <LayoutDashboard aria-hidden="true" />
                    <span>控制台</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>

                {hasDynamicMenus
                  ? dynamicMenus.map((node) => (
                      <DynamicTopLevelMenuNode
                        key={node.code}
                        node={node}
                        pathname={location.pathname}
                      />
                    ))
                  : staticMenus.map((item) => (
                      <SidebarMenuItem key={item.key}>
                        <SidebarMenuButton
                          isActive={location.pathname === item.path}
                          tooltip={item.label}
                          render={<Link to={item.path} />}
                        >
                          <FolderKanban aria-hidden="true" />
                          <span>{item.label}</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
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
                        aria-label="账号菜单"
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
                      <span className="truncate font-medium">{displayName ?? '当前账号'}</span>
                      {user ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {user.deptName ? `${user.username} · ${user.deptName}` : user.username}
                        </span>
                      ) : null}
                    </div>
                    {user?.isSuperAdmin ? (
                      <Badge variant="secondary" className="group-data-[collapsible=icon]:hidden">
                        超管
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
                                部门：{user.deptName}
                              </span>
                            ) : null}
                          </div>
                          {user?.isSuperAdmin ? <Badge variant="secondary">超管</Badge> : null}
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
                              onClick={() => setOpenActionKey(action.key)}
                            >
                              {action.label}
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
                          onClick={() => void handleLogout()}
                        >
                          <LogOut aria-hidden="true" />
                          <span>退出登录</span>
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

      <SidebarInset>
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b px-4">
          <div className="flex items-center gap-2">
            <SidebarTrigger className="-ml-1" aria-label="切换侧边栏" />
            <Separator orientation="vertical" className="mr-2 data-vertical:h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                {breadcrumbTrail.length > 0 ? (
                  <>
                    <BreadcrumbItem className="hidden md:block">
                      <BreadcrumbLink render={<Link to="/" />}>控制台</BreadcrumbLink>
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
                    <BreadcrumbPage>控制台</BreadcrumbPage>
                  </BreadcrumbItem>
                )}
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button type="button" variant="ghost" size="icon" aria-label="切换主题" />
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
                <span>浅色</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme('dark')}>
                <Moon aria-hidden="true" />
                <span>深色</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTheme('system')}>
                <Laptop aria-hidden="true" />
                <span>跟随系统</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        <main className="flex-1 p-6">
          <Outlet />
        </main>
      </SidebarInset>

      {registry.accountActions.map((action) => (
        <div key={action.key}>
          {action.renderDialog({
            open: openActionKey === action.key,
            onOpenChange: (nextOpen) => {
              setOpenActionKey(nextOpen ? action.key : null);
            },
          })}
        </div>
      ))}
    </SidebarProvider>
  );
}
