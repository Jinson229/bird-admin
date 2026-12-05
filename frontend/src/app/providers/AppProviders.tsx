import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useState, type ReactNode } from 'react';
import { AuthProvider, type AuthUser } from '@/common/auth/AuthProvider';
import { ThemeProvider, type ThemeMode } from '@/common/theme/ThemeProvider';

export interface AppProvidersProps {
  children: ReactNode;
  defaultTheme?: ThemeMode;
  initialSession?: { token: string; user: AuthUser } | null;
  initialToken?: string | null;
  initialUser?: AuthUser | null;
  disableAutoHydrate?: boolean;
  fetchCurrentUser?: (token: string, signal: AbortSignal) => Promise<AuthUser>;
  performLogout?: (token: string) => Promise<void>;
  queryClient?: QueryClient;
}

/**
 * 全局 Context 聚合层：按主题 -> React Query -> 认证上下文顺序包裹应用，
 * 并在会话切换/退出时自动取消在途查询并清空查询缓存。
 */
export function AppProviders({
  children,
  defaultTheme = 'light',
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

  return (
    <ThemeProvider defaultTheme={defaultTheme}>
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
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
