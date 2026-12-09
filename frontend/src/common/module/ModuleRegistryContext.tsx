import { createContext, useContext, type ReactNode } from 'react';
import type { ModuleRegistry } from './types';

const ModuleRegistryContext = createContext<ModuleRegistry | null>(null);

export interface RegisteredRouteOption {
  path: string;
  permission?: string;
  label: string;
}

/**
 * 模块注册表只读上下文：由应用根路由统一注入，使菜单管理等模块能读取全站已注册受保护路由清单，
 * 同时严守 ESLint 模块边界与显式数据流约束。
 */
export function ModuleRegistryProvider({
  registry,
  children,
}: {
  registry: ModuleRegistry;
  children: ReactNode;
}) {
  return (
    <ModuleRegistryContext.Provider value={registry}>{children}</ModuleRegistryContext.Provider>
  );
}

/** 获取当前已注册的全站受保护前端路由与对应推荐权限码列表（未包裹 Provider 时安全返回空数组）。 */
export function useRegisteredRouteOptions(): readonly RegisteredRouteOption[] {
  const registry = useContext(ModuleRegistryContext);
  if (!registry) {
    return [];
  }

  const labelByPath = new Map<string, string>();
  for (const menu of registry.menus) {
    labelByPath.set(menu.path, menu.label);
  }

  return registry.routes.map((route) => ({
    path: route.path,
    permission: route.permission,
    label: route.title ?? labelByPath.get(route.path) ?? route.path,
  }));
}
