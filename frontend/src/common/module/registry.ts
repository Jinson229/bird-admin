import { registerModuleLocales } from '@/common/i18n';
import type {
  AccountActionDefinition,
  AppRouteDefinition,
  MenuItemDefinition,
  ModuleDefinition,
  ModuleRegistry,
} from './types';

/** 规范化站内路由路径：合并前导/尾部斜杠，根路径恒返回 "/"。 */
export function normalizeRoutePath(path: string): string {
  const trimmed = path.replace(/^\/+|\/+$/g, '');
  return `/${trimmed}`;
}

function normalizePath(path: string): string {
  return normalizeRoutePath(path);
}

/**
 * 前端模块注册表构造器：聚合全部模块的受保护路由、独立公开路由、菜单、顶栏账号操作、
 * 多语言资源与内置导航标题键映射及权限码，启动期检测重复模块名、重复路由路径、
 * 重复权限码、重复账号操作键与重复菜单标题映射 code，防止静默覆盖。
 */
export function createModuleRegistry(modules: readonly ModuleDefinition[]): ModuleRegistry {
  const seenNames = new Set<string>();
  const seenRoutes = new Set<string>();
  const seenPermissions = new Set<string>();
  const seenAccountActions = new Set<string>();
  const menuTitleKeys: Record<string, string> = {};

  const routes: AppRouteDefinition[] = [];
  const publicRoutes: AppRouteDefinition[] = [];
  const menus: MenuItemDefinition[] = [];
  const accountActions: AccountActionDefinition[] = [];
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

    for (const pubRoute of mod.publicRoutes ?? []) {
      const key = normalizePath(pubRoute.path);
      if (seenRoutes.has(key)) {
        throw new Error(`Duplicate frontend public route path "${key}" in module "${cleanName}".`);
      }
      seenRoutes.add(key);
      publicRoutes.push(pubRoute);
    }

    for (const action of mod.accountActions ?? []) {
      const actionKey = action.key.trim();
      if (actionKey === '') {
        throw new Error(`Account action key must be non-empty in module "${cleanName}".`);
      }
      if (seenAccountActions.has(actionKey)) {
        throw new Error(`Duplicate frontend account action key "${actionKey}" in module "${cleanName}".`);
      }
      seenAccountActions.add(actionKey);
      accountActions.push(action);
    }

    for (const [menuCode, titleKey] of Object.entries(mod.menuTitleKeys ?? {})) {
      const cleanCode = menuCode.trim();
      const cleanTitleKey = titleKey.trim();
      if (cleanCode === '' || cleanTitleKey === '') {
        throw new Error(`Invalid menuTitleKeys entry in module "${cleanName}".`);
      }
      if (Object.prototype.hasOwnProperty.call(menuTitleKeys, cleanCode)) {
        throw new Error(
          `Duplicate frontend menuTitleKeys code "${cleanCode}" in module "${cleanName}".`
        );
      }
      menuTitleKeys[cleanCode] = cleanTitleKey;
    }

    for (const menu of mod.menus) {
      menus.push(menu);
    }
  }

  registerModuleLocales(modules);

  menus.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  accountActions.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  return {
    modules,
    routes,
    publicRoutes,
    menus,
    accountActions,
    permissions,
    menuTitleKeys: Object.freeze(menuTitleKeys),
    getAccessibleMenus: (hasPermission) =>
      menus.filter((item) => hasPermission(item.permission)),
  };
}
