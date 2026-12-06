import {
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
import { useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '@/common/auth/AuthProvider';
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

/**
 * 管理后台主布局壳层（shadcn/ui Dashboard 范式）：
 * - 左侧可折叠 Sidebar 按权限过滤模块菜单；
 * - 侧边栏底部 NavUser DropdownMenu 承载模块注册表聚合的账号操作（accountActions）与退出登录；
 * - 顶栏提供 SidebarTrigger、当前路径 Breadcrumb 与基于 next-themes 的三态主题切换菜单。
 */
export function AdminLayout({ registry }: AdminLayoutProps) {
  const { hasPermission, user, logout } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [openActionKey, setOpenActionKey] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const menus = registry.getAccessibleMenus(hasPermission);
  const activeMenu = menus.find((item) => item.path === location.pathname) ?? null;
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
                {menus.map((item) => (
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
                          {user.username}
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
                {activeMenu ? (
                  <>
                    <BreadcrumbItem className="hidden md:block">
                      <BreadcrumbLink render={<Link to="/" />}>控制台</BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator className="hidden md:block" />
                    <BreadcrumbItem>
                      <BreadcrumbPage>{activeMenu.label}</BreadcrumbPage>
                    </BreadcrumbItem>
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
