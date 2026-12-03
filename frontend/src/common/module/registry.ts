import type { AppRouteDefinition, MenuItemDefinition, ModuleDefinition, ModuleRegistry } from './types';

function normalizePath(path: string): string {
  const trimmed = path.replace(/^\/+|\/+$/g, '');
  return `/${trimmed}`;
}

export function createModuleRegistry(modules: readonly ModuleDefinition[]): ModuleRegistry {
  const seenNames = new Set<string>();
  const seenRoutes = new Set<string>();
  const seenPermissions = new Set<string>();

  const routes: AppRouteDefinition[] = [];
  const menus: MenuItemDefinition[] = [];
  const permissions: string[] = [];

  for (const mod of modules) {
    const cleanName = mod.name.trim();
    if (cleanName === '') {
      throw new Error('Module name must be a non-empty string.');
    }
    if (seenNames.has(cleanName)) {
      throw new Error(`Duplicate frontend module name "${cleanName}".`);
    }
    seenNames.add(cleanName);

    for (const perm of mod.permissions) {
      if (seenPermissions.has(perm)) {
        throw new Error(`Duplicate frontend permission code "${perm}" in module "${cleanName}".`);
      }
      seenPermissions.add(perm);
      permissions.push(perm);
    }

    for (const route of mod.routes) {
      const key = normalizePath(route.path);
      if (seenRoutes.has(key)) {
        throw new Error(`Duplicate frontend route path "${key}" in module "${cleanName}".`);
      }
      seenRoutes.add(key);
      routes.push(route);
    }

    for (const menu of mod.menus) {
      menus.push(menu);
    }
  }

  menus.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  return {
    modules,
    routes,
    menus,
    permissions,
    getAccessibleMenus: (hasPermission) =>
      menus.filter((item) => hasPermission(item.permission)),
  };
}
