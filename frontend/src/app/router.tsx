import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Route, Routes, useNavigate } from 'react-router';
import { RouteGuard } from '@/common/auth/RouteGuard';
import { EmptyView } from '@/common/components/StateViews';
import { ModuleRegistryProvider } from '@/common/module/ModuleRegistryContext';
import type { ModuleRegistry } from '@/common/module/types';
import { TabsProvider, useRestoreTabScroll } from '@/common/navigation/TabsProvider';
import { useSseNotificationContextOptional } from '@/common/sse';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AdminLayout } from './layouts/AdminLayout';

function SseRouterNavigatorBridge() {
  const navigate = useNavigate();
  const sseCtx = useSseNotificationContextOptional();

  useEffect(() => {
    if (!sseCtx) {
      return;
    }
    return sseCtx.registerNavigator((to) => {
      void navigate(to);
    });
  }, [sseCtx, navigate]);

  return null;
}

export interface AppRoutesProps {
  registry: ModuleRegistry;
}

function DashboardOverview({ moduleCount }: { moduleCount: number }) {
  const { t } = useTranslation('common');
  useRestoreTabScroll('/', true);

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>{t('dashboard.title')}</CardTitle>
        <CardDescription>
          {t('dashboard.description', { count: moduleCount })}
        </CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        {t('dashboard.apiHint')}
      </CardContent>
    </Card>
  );
}

function NotFoundRouteView() {
  const { t } = useTranslation('common');
  return (
    <EmptyView
      title={t('states.notFoundTitle')}
      description={t('states.notFoundDescription')}
    />
  );
}

/**
 * 根路由表：在 AuthProvider 之下、Routes 之上挂载 TabsProvider（统一管理文档纯标题与会话内多标签状态），
 * 独立挂载公开路由（脱离后台布局），其余受保护后台路由统一经 AdminLayout 与 RouteGuard 鉴权拦截。
 */
export function AppRoutes({ registry }: AppRoutesProps) {
  return (
    <ModuleRegistryProvider registry={registry}>
      <SseRouterNavigatorBridge />
      <TabsProvider registry={registry}>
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
            <Route path="*" element={<NotFoundRouteView />} />
          </Route>
        </Routes>
      </TabsProvider>
    </ModuleRegistryProvider>
  );
}
