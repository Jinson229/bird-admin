import { Route, Routes } from 'react-router';
import { RouteGuard } from '@/common/auth/RouteGuard';
import { EmptyView } from '@/common/components/StateViews';
import { ModuleRegistryProvider } from '@/common/module/ModuleRegistryContext';
import type { ModuleRegistry } from '@/common/module/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AdminLayout } from './layouts/AdminLayout';

export interface AppRoutesProps {
  registry: ModuleRegistry;
}

function DashboardOverview({ moduleCount }: { moduleCount: number }) {
  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>bird-admin 管理后台基座已就绪</CardTitle>
        <CardDescription>
          当前已装配 {moduleCount} 个前端业务模块，可通过 src/modules/index.ts 挂载新模块。
        </CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        所有接口默认采用同源 /api 前缀并透传响应头 X-Request-Id。
      </CardContent>
    </Card>
  );
}

/**
 * 根路由表：独立挂载模块声明的 publicRoutes（脱离后台布局），
 * 其余后台路由统一经受保护 AdminLayout 与 RouteGuard 鉴权拦截。
 */
export function AppRoutes({ registry }: AppRoutesProps) {
  return (
    <ModuleRegistryProvider registry={registry}>
      <Routes>
        {registry.publicRoutes.map((route) => (
          <Route key={route.path} path={route.path} element={route.element} />
        ))}

        <Route
          path="/"
          element={
            <RouteGuard requireAuth>
              <AdminLayout registry={registry} />
            </RouteGuard>
          }
        >
          <Route index element={<DashboardOverview moduleCount={registry.modules.length} />} />
          {registry.routes.map((route) => (
            <Route
              key={route.path}
              path={route.path.replace(/^\/+/, '')}
              element={
                <RouteGuard
                  requireAuth={route.requireAuth ?? true}
                  permission={route.permission}
                >
                  {route.element}
                </RouteGuard>
              }
            />
          ))}
          <Route
            path="*"
            element={<EmptyView title="404 页面不存在" description="请检查访问路径或从左侧菜单进入。" />}
          />
        </Route>
      </Routes>
    </ModuleRegistryProvider>
  );
}
