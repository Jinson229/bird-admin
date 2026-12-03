import { useMemo } from 'react';
import { BrowserRouter } from 'react-router';
import { createModuleRegistry } from '@/common/module/registry';
import { appModules } from '@/modules';
import { AppProviders } from './providers/AppProviders';
import { AppRoutes } from './router';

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
