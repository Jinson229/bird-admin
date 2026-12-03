import type { ReactNode } from 'react';

export interface AppRouteDefinition {
  path: string;
  element: ReactNode;
  permission?: string;
  requireAuth?: boolean;
}

export interface MenuItemDefinition {
  key: string;
  label: string;
  path: string;
  permission?: string;
  order?: number;
}

export interface ModuleDefinition {
  name: string;
  routes: readonly AppRouteDefinition[];
  menus: readonly MenuItemDefinition[];
  permissions: readonly string[];
}

export interface ModuleRegistry {
  modules: readonly ModuleDefinition[];
  routes: readonly AppRouteDefinition[];
  menus: readonly MenuItemDefinition[];
  permissions: readonly string[];
  getAccessibleMenus: (hasPermission: (code?: string) => boolean) => MenuItemDefinition[];
}
