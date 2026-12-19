import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';
import { ErrorView, ForbiddenView, LoadingView } from '@/common/components/StateViews';
import { Button } from '@/components/ui/button';
import { useAuth } from './AuthProvider';

/**
 * 过滤并规范化登录回跳路径：仅接受单个 "/" 开头且不含协议/双斜杠/反斜杠的站内相对路径，
 * 且禁止回跳至 /login 本身，防止开放重定向漏洞。
 */
export function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw) {
    return '/';
  }
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /^\/https?:/i.test(trimmed)
  ) {
    return '/';
  }
  if (trimmed === '/login' || trimmed.startsWith('/login?')) {
    return '/';
  }
  return trimmed;
}

function RedirectToLogin() {
  const location = useLocation();
  const currentTarget = sanitizeRedirectPath(`${location.pathname}${location.search}${location.hash}`);
  const loginUrl =
    currentTarget === '/'
      ? '/login'
      : `/login?redirect=${encodeURIComponent(currentTarget)}`;

  return <Navigate to={loginUrl} replace />;
}

export interface RouteGuardProps {
  children: ReactNode;
  requireAuth?: boolean;
  permission?: string;
  unauthenticatedFallback?: ReactNode;
}

/**
 * 页面级路由守卫：
 * - hydrating 态展示加载视图不提前跳转；
 * - error 态（网络/5xx）保留凭证展示可重试与退出重登视图；
 * - unauthenticated 态自动重定向至 /login?redirect=...；
 * - 已认证但无权限展示 403 ForbiddenView。
 */
export function RouteGuard({
  children,
  requireAuth = true,
  permission,
  unauthenticatedFallback,
}: RouteGuardProps) {
  const { t } = useTranslation('common');
  const { status, isAuthenticated, hydrateError, hasPermission, retryHydrate, clearSession } = useAuth();

  if (requireAuth) {
    if (status === 'hydrating') {
      return <LoadingView label={t('states.hydratingSession')} />;
    }

    if (status === 'error') {
      return (
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 p-6">
          <ErrorView
            title={t('states.hydrateFailedTitle')}
            message={hydrateError?.message ?? t('states.hydrateFailedMessage')}
            requestId={hydrateError?.requestId}
            onRetry={retryHydrate}
          />
          <Button type="button" variant="ghost" size="sm" onClick={clearSession}>
            {t('states.relogin')}
          </Button>
        </div>
      );
    }

    if (!isAuthenticated) {
      if (unauthenticatedFallback !== undefined) {
        return <>{unauthenticatedFallback}</>;
      }
      return <RedirectToLogin />;
    }
  }

  if (permission && !hasPermission(permission)) {
    return <ForbiddenView permission={permission} />;
  }

  return <>{children}</>;
}
