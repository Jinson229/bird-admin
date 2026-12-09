import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { useCallback, useState, type ReactNode } from 'react';
import { AuthProvider, type AuthUser } from '@/common/auth/AuthProvider';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';

export type ThemePreference = 'light' | 'dark' | 'system';

export interface AppProvidersProps {
  children: ReactNode;
  defaultTheme?: ThemePreference;
  initialSession?: { token: string; user: AuthUser } | null;
  initialToken?: string | null;
  initialUser?: AuthUser | null;
  disableAutoHydrate?: boolean;
  fetchCurrentUser?: (token: string, signal: AbortSignal) => Promise<AuthUser>;
  performLogout?: (token: string) => Promise<void>;
  queryClient?: QueryClient;
}

/**
 * 全局 Context 聚合层：按 next-themes 主题 -> Base UI Tooltip -> React Query -> 认证上下文顺序包裹应用，
 * 挂载全局 Sonner Toaster，并在会话切换/退出时自动取消在途查询并清空查询缓存。
 */
export function AppProviders({
  children,
  defaultTheme = 'system',
  initialSession,
  initialToken,
  initialUser,
  disableAutoHydrate,
  fetchCurrentUser,
  performLogout,
  queryClient: providedQueryClient,
}: AppProvidersProps) {
  const [internalQueryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
          },
        },
      })
  );
  const queryClient = providedQueryClient ?? internalQueryClient;

  const handleSessionChange = useCallback(() => {
    void queryClient.cancelQueries();
    queryClient.clear();
  }, [queryClient]);

  // createRoot 应用由 next-themes 的 effect 应用主题，无需执行 SSR 初始化脚本。
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme={defaultTheme}
      enableSystem
      disableTransitionOnChange
      scriptProps={{ type: 'text/plain' }}
    >
      <TooltipProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider
            initialSession={initialSession}
            initialToken={initialToken}
            initialUser={initialUser}
            disableAutoHydrate={disableAutoHydrate}
            fetchCurrentUser={fetchCurrentUser}
            performLogout={performLogout}
            onSessionChange={handleSessionChange}
          >
            {children}
            <Toaster richColors position="top-right" />
          </AuthProvider>
        </QueryClientProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
