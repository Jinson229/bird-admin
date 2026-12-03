import type { ReactNode } from 'react';
import { ForbiddenView } from '@/common/components/StateViews';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from './AuthProvider';

export interface RouteGuardProps {
  children: ReactNode;
  requireAuth?: boolean;
  permission?: string;
  unauthenticatedFallback?: ReactNode;
}

export function RouteGuard({
  children,
  requireAuth = true,
  permission,
  unauthenticatedFallback,
}: RouteGuardProps) {
  const { isAuthenticated, hasPermission } = useAuth();

  if (requireAuth && !isAuthenticated) {
    if (unauthenticatedFallback !== undefined) {
      return <>{unauthenticatedFallback}</>;
    }
    return (
      <Card role="alert" className="mx-auto max-w-md text-center">
        <CardHeader>
          <CardTitle className="text-base">401 未登录</CardTitle>
          <CardDescription>请先登录后再访问此页面。</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (permission && !hasPermission(permission)) {
    return <ForbiddenView permission={permission} />;
  }

  return <>{children}</>;
}
