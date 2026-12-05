import { LogOut, Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '@/common/auth/AuthProvider';
import type { ModuleRegistry } from '@/common/module/types';
import { useTheme } from '@/common/theme/ThemeProvider';
import { cn } from '@/common/utils/cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';

export interface AdminLayoutProps {
  registry: ModuleRegistry;
}

/**
 * 管理后台主布局壳层：按当前权限过滤侧边栏菜单，
 * 并在顶栏渲染当前用户信息、经注册表聚合的账号操作（如修改密码）与退出登录按钮。
 */
export function AdminLayout({ registry }: AdminLayoutProps) {
  const { hasPermission, user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [openActionKey, setOpenActionKey] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const menus = registry.getAccessibleMenus(hasPermission);
  const displayName = user ? (user.nickname && user.nickname !== '' ? user.nickname : user.username) : null;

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
    <div className="flex min-h-screen bg-background text-foreground">
      <aside className="flex w-60 flex-col border-r border-border bg-card">
        <div className="flex h-14 items-center justify-between px-4">
          <Link to="/" className="text-base font-semibold tracking-tight">
            bird-admin
          </Link>
          <Badge variant="secondary">v0.1</Badge>
        </div>
        <Separator />
        <nav aria-label="主导航" className="flex-1 space-y-1 p-3">
          <Link
            to="/"
            className={cn(
              'block rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground',
              location.pathname === '/' ? 'bg-accent text-accent-foreground' : 'text-muted-foreground'
            )}
          >
            控制台
          </Link>
          {menus.map((item) => (
            <Link
              key={item.key}
              to={item.path}
              className={cn(
                'block rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground',
                location.pathname === item.path
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground'
              )}
            >
              {item.label}
            </Link>
          ))}
        </nav>
      </aside>

      <div className="flex flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-border bg-card px-6">
          <span className="text-sm text-muted-foreground">模块化管理后台</span>
          <div className="flex items-center gap-2">
            {displayName ? (
              <div className="flex items-center gap-2">
                <Badge variant="outline">{displayName}</Badge>
                {user?.isSuperAdmin ? <Badge variant="secondary">超管</Badge> : null}
              </div>
            ) : null}

            {registry.accountActions.map((action) => (
              <Button
                key={action.key}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setOpenActionKey(action.key)}
              >
                {action.label}
              </Button>
            ))}

            {user ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isLoggingOut}
                onClick={() => void handleLogout()}
              >
                <LogOut className="mr-1 h-4 w-4" aria-hidden="true" />
                退出登录
              </Button>
            ) : null}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="切换明暗主题"
              onClick={toggleTheme}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        </header>

        <main className="flex-1 p-6">
          <Outlet />
        </main>
      </div>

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
    </div>
  );
}
