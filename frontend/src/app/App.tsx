import { useMemo } from 'react';
import { BrowserRouter } from 'react-router';
import { createModuleRegistry } from '@/common/module/registry';
import { appModules } from '@/modules';
import { AppProviders } from './providers/AppProviders';
import { AppRoutes } from './router';

/** 应用根组件：装配模块注册表、全局 Provider 树与客户端路由。 */
export function App() {
  const registry = useMemo(() => createModuleRegistry(appModules), []);

  return (
    <AppProviders>
      <BrowserRouter>
        <AppRoutes registry={registry} />
      </BrowserRouter>
    </AppProviders>
  );
}
