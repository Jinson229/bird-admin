import type { ReactNode } from 'react';
import { useAuth } from './AuthProvider';

export interface PermissionGuardProps {
  code: string;
  children: ReactNode;
  fallback?: ReactNode;
}

/**
 * 按钮/局部区块级权限码守卫：当前用户缺少指定权限码时不渲染子节点（或渲染 fallback）。
 */
export function PermissionGuard({ code, children, fallback = null }: PermissionGuardProps) {
  const { hasPermission } = useAuth();
  if (!hasPermission(code)) {
    return <>{fallback}</>;
  }
  return <>{children}</>;
}
