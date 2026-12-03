import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { AuthProvider, type AuthUser } from '@/common/auth/AuthProvider';
import { ThemeProvider, type ThemeMode } from '@/common/theme/ThemeProvider';

export interface AppProvidersProps {
  children: ReactNode;
  defaultTheme?: ThemeMode;
  initialToken?: string | null;
  initialUser?: AuthUser | null;
}

export function AppProviders({
  children,
  defaultTheme = 'light',
  initialToken = null,
  initialUser = null,
}: AppProvidersProps) {
  const [queryClient] = useState(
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

  return (
    <ThemeProvider defaultTheme={defaultTheme}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider initialToken={initialToken} initialUser={initialUser}>
          {children}
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
