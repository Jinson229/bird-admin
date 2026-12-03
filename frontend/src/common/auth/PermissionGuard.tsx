import type { ReactNode } from 'react';
import { useAuth } from './AuthProvider';

export interface PermissionGuardProps {
  code: string;
  children: ReactNode;
  fallback?: ReactNode;
}

export function PermissionGuard({ code, children, fallback = null }: PermissionGuardProps) {
  const { hasPermission } = useAuth();
  if (!hasPermission(code)) {
    return <>{fallback}</>;
  }
  return <>{children}</>;
}
