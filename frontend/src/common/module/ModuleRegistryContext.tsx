import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { translateKeyStrict } from '@/common/i18n';
import { useLocale } from '@/common/i18n/I18nProvider';
import type { MenuItemDefinition, ModuleRegistry } from './types';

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

/** 获取当前已注册的全站受保护前端路由与对应推荐权限码列表（按当前活动语言动态解析标题，未包裹 Provider 时返回空数组）。 */
export function useRegisteredRouteOptions(): readonly RegisteredRouteOption[] {
  const registry = useContext(ModuleRegistryContext);
  const { locale } = useLocale();

  return useMemo(() => {
    if (!registry) {
      return [];
    }

    const menuByPath = new Map<string, MenuItemDefinition>();
    for (const menu of registry.menus) {
      menuByPath.set(menu.path, menu);
    }

    return registry.routes.map((route) => {
      const matchedMenu = menuByPath.get(route.path);
      const fromRouteKey = route.titleKey ? translateKeyStrict(route.titleKey, locale) : null;
      const fromMenuKey = matchedMenu?.labelKey
        ? translateKeyStrict(matchedMenu.labelKey, locale)
        : null;
      const label =
        fromRouteKey ?? fromMenuKey ?? route.title ?? matchedMenu?.label ?? route.path;

      return {
        path: route.path,
        permission: route.permission,
        label,
      };
    });
  }, [registry, locale]);
}
