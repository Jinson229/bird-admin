import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { useCallback, useState, type ReactNode } from 'react';
import {
  AuthProvider,
  type AuthUser,
  type FetchCurrentUserResult,
} from '@/common/auth/AuthProvider';
import { I18nProvider } from '@/common/i18n/I18nProvider';
import type { SupportedLocale } from '@/common/i18n/types';
import { NavigationLocaleSyncProvider } from '@/common/navigation/NavigationLocaleSyncProvider';
import {
  SseNotificationProvider,
  type SseBroadcastChannelLike,
  type SseClientOptions,
  type SseManagedClient,
  type SseNotificationManager,
} from '@/common/sse';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';

export type ThemePreference = 'light' | 'dark' | 'system';

export interface AppProvidersProps {
  children: ReactNode;
  defaultTheme?: ThemePreference;
  initialLocale?: SupportedLocale;
  initialSession?: { token: string; user: AuthUser; menusLocale?: SupportedLocale | null } | null;
  initialToken?: string | null;
  initialUser?: AuthUser | null;
  initialMenusLocale?: SupportedLocale | null;
  disableAutoHydrate?: boolean;
  fetchCurrentUser?: (token: string, signal: AbortSignal) => Promise<FetchCurrentUserResult>;
  performLogout?: (token: string) => Promise<void>;
  queryClient?: QueryClient;
  disableSse?: boolean;
  sseFetchImpl?: typeof fetch;
  sseCreateChannel?: (name: string) => SseBroadcastChannelLike | null;
  sseCreateClient?: (clientOptions: SseClientOptions) => SseManagedClient;
  sseManager?: SseNotificationManager;
}

/**
 * 全局 Context 聚合层：按 next-themes 主题 -> Base UI Tooltip -> React Query -> 认证上下文 -> SSE 实时通知顺序包裹应用，
 * 挂载右上角可控排序 SSE 通知堆栈与 Sonner Toaster，通过实时高度动态偏移实现零重叠协同排版，
 * 并在会话切换/退出时自动取消在途查询、清空查询缓存、断开 SSE 连接并销毁旧会话通知。
 */
export function AppProviders({
  children,
  defaultTheme = 'system',
  initialLocale,
  initialSession,
  initialToken,
  initialUser,
  initialMenusLocale,
  disableAutoHydrate,
  fetchCurrentUser,
  performLogout,
  queryClient: providedQueryClient,
  disableSse = false,
  sseFetchImpl,
  sseCreateChannel,
  sseCreateClient,
  sseManager,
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
  const [sseViewportHeight, setSseViewportHeight] = useState(0);

  const handleSessionChange = useCallback(() => {
    void queryClient.cancelQueries();
    queryClient.clear();
  }, [queryClient]);

  // createRoot 应用由 next-themes 的 effect 应用主题，无需执行 SSR 初始化脚本。
  return (
    <I18nProvider initialLocale={initialLocale}>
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
              initialMenusLocale={initialMenusLocale}
              disableAutoHydrate={disableAutoHydrate}
              fetchCurrentUser={fetchCurrentUser}
              performLogout={performLogout}
              onSessionChange={handleSessionChange}
            >
              <NavigationLocaleSyncProvider>
                <SseNotificationProvider
                  disabled={disableSse}
                  fetchImpl={sseFetchImpl}
                  createChannel={sseCreateChannel}
                  createClient={sseCreateClient}
                  manager={sseManager}
                  onViewportHeightChange={setSseViewportHeight}
                >
                  {children}
                </SseNotificationProvider>
                <Toaster
                  richColors
                  position="top-right"
                  offset={sseViewportHeight > 0 ? { top: sseViewportHeight + 36 } : undefined}
                  mobileOffset={sseViewportHeight > 0 ? { top: sseViewportHeight + 28 } : undefined}
                />
              </NavigationLocaleSyncProvider>
            </AuthProvider>
          </QueryClientProvider>
        </TooltipProvider>
      </ThemeProvider>
    </I18nProvider>
  );
}
