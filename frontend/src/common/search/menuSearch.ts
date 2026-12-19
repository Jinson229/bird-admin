import type { AuthMenuNode } from '@/common/auth/AuthProvider';
import { getActiveLocale, translateKeyStrict, type SupportedLocale } from '@/common/i18n';
import { normalizeRoutePath } from '@/common/module/registry';
import type { AppRouteDefinition, MenuItemDefinition } from '@/common/module/types';
import { resolveLocalizedRouteTitle } from '@/common/navigation/displayMenus';
import {
  PAGE_ICON_DASHBOARD,
  resolveSpecialPageTitle,
} from '@/common/navigation/pageTitle';
import type { GlobalSearchItem, GlobalSearchProvider } from './types';

/** 校验路径为单斜杠开头的安全站内相对路径，拒绝 //、\ 与外链协议。 */
export function isSafeInternalRoutePath(rawPath: string | null | undefined): rawPath is string {
  if (!rawPath) {
    return false;
  }
  const trimmed = rawPath.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /^\/https?:/i.test(trimmed)
  ) {
    return false;
  }
  return true;
}

/**
 * 校验目标站内路径是否为已注册前端路由且通过当前用户权限检查：
 * - 根路径 "/"（控制台）始终可访问；
 * - 其他路径必须存在于已注册受保护路由表且同时满足前端路由权限码与可选菜单权限码，防 404 与 403。
 */
export function canAccessRegisteredMenuPath(options: {
  readonly path: string;
  readonly routes: readonly AppRouteDefinition[];
  readonly hasPermission: (code?: string) => boolean;
  readonly menuPermission?: string | null;
}): boolean {
  if (!isSafeInternalRoutePath(options.path)) {
    return false;
  }
  const normalized = normalizeRoutePath(options.path);
  if (normalized === '/') {
    return true;
  }
  const matchedRoute = options.routes.find(
    (route) => normalizeRoutePath(route.path) === normalized
  );
  if (!matchedRoute) {
    return false;
  }
  if (matchedRoute.permission && !options.hasPermission(matchedRoute.permission)) {
    return false;
  }
  if (options.menuPermission && !options.hasPermission(options.menuPermission)) {
    return false;
  }
  return true;
}

export interface BuildMenuSearchItemsOptions {
  /** 已统一解析标题的展示导航菜单树：undefined 表示未提供（兼容回退静态菜单）；[] 表示无可见动态菜单（绝不回退）。 */
  readonly userMenus?: readonly AuthMenuNode[];
  /** 已通过权限过滤的静态回退菜单列表（仅在 userMenus === undefined 时消费）。 */
  readonly staticMenus: readonly MenuItemDefinition[];
  /** 前端模块注册表声明的全部受保护路由（用于校验已注册路由、权限码与默认图标）。 */
  readonly routes: readonly AppRouteDefinition[];
  readonly hasPermission: (code?: string) => boolean;
  /** 当前活动语言（用于内置控制台与静态回退菜单标题本地化）。 */
  readonly locale?: SupportedLocale;
}

/**
 * 构建与左侧边栏 100% 同源、且经过「已注册前端路由 + 当前用户权限」双重校验的菜单搜索索引：
 * - 内置「控制台 / Dashboard」（/）固定位于首项；
 * - 目录节点（type=1）不作为独立结果项，其解析后标题拼接至全部下属页面节点的 breadcrumb 与 searchText；
 * - 按规范化路径去重，绝不暴露未注册（404）、无权（403）或非法外链菜单。
 */
export function buildMenuSearchItems(
  options: BuildMenuSearchItemsOptions
): readonly GlobalSearchItem[] {
  const { userMenus, staticMenus, routes, hasPermission } = options;
  const currentLocale = options.locale ?? getActiveLocale();
  const dashboardTitle = resolveSpecialPageTitle('dashboard', currentLocale);

  const routeMap = new Map<string, AppRouteDefinition>();
  for (const route of routes) {
    routeMap.set(normalizeRoutePath(route.path), route);
  }

  const seenPaths = new Set<string>(['/']);
  const items: GlobalSearchItem[] = [
    {
      id: 'menu:/',
      title: dashboardTitle,
      breadcrumb: dashboardTitle,
      path: '/',
      icon: PAGE_ICON_DASHBOARD,
      searchText: `${dashboardTitle} /`.toLowerCase(),
    },
  ];

  const appendIfAccessible = (entry: {
    rawPath: string | null | undefined;
    title: string;
    ancestors: readonly string[];
    icon?: string | null;
    menuPermission?: string | null;
  }) => {
    if (!isSafeInternalRoutePath(entry.rawPath)) {
      return;
    }
    const normalizedPath = normalizeRoutePath(entry.rawPath);
    if (seenPaths.has(normalizedPath)) {
      return;
    }

    const matchedRoute = routeMap.get(normalizedPath);
    if (!matchedRoute) {
      // 未在前端模块路由表注册的路径不得进入搜索结果（防 404）
      return;
    }
    if (matchedRoute.permission && !hasPermission(matchedRoute.permission)) {
      // 即使后端下发 permission_code=null 的菜单，若前端路由要求权限且无权仍严禁展示（防 403）
      return;
    }
    if (entry.menuPermission && !hasPermission(entry.menuPermission)) {
      return;
    }

    const fallbackRouteTitle = resolveLocalizedRouteTitle(matchedRoute, undefined, currentLocale);
    const cleanTitle = entry.title.trim() || fallbackRouteTitle || normalizedPath;
    const trail = [...entry.ancestors, cleanTitle].filter((seg) => seg.trim() !== '');
    const breadcrumb = trail.join(' / ');
    seenPaths.add(normalizedPath);

    items.push({
      id: `menu:${normalizedPath}`,
      title: cleanTitle,
      breadcrumb,
      path: normalizedPath,
      icon: entry.icon ?? matchedRoute.icon ?? null,
      searchText: [...trail, normalizedPath].join(' ').toLowerCase(),
    });
  };

  if (userMenus !== undefined) {
    const walkDynamic = (nodes: readonly AuthMenuNode[], ancestors: readonly string[]) => {
      for (const node of nodes) {
        if (node.type === 1) {
          const nextAncestors = node.title.trim() !== '' ? [...ancestors, node.title.trim()] : ancestors;
          if (node.children.length > 0) {
            walkDynamic(node.children, nextAncestors);
          }
          continue;
        }

        if (node.type === 2) {
          appendIfAccessible({
            rawPath: node.routePath,
            title: node.title,
            ancestors,
            icon: node.icon,
            menuPermission: node.permissionCode,
          });
        }
      }
    };

    walkDynamic(userMenus, []);
    return items;
  }

  for (const menu of staticMenus) {
    const label =
      (menu.labelKey ? translateKeyStrict(menu.labelKey, currentLocale) : null) ?? menu.label;
    appendIfAccessible({
      rawPath: menu.path,
      title: label,
      ancestors: [],
      menuPermission: menu.permission,
    });
  }

  return items;
}

/**
 * 不区分大小写多词交集匹配：
 * - 空输入原序返回全部条目；
 * - 空白分隔的多个词元必须同时出现在条目的 searchText（标题 + 祖先目录 + 路由路径）中才命中。
 */
export function filterMenuSearchItems(
  items: readonly GlobalSearchItem[],
  rawQuery: string
): readonly GlobalSearchItem[] {
  const normalized = rawQuery.trim().toLowerCase();
  if (normalized === '') {
    return items;
  }

  const tokens = normalized.split(/\s+/).filter((token) => token !== '');
  if (tokens.length === 0) {
    return items;
  }

  return items.filter((item) => tokens.every((token) => item.searchText.includes(token)));
}

/** 创建一期内置的同步菜单搜索提供者。 */
export function createMenuSearchProvider(
  items: readonly GlobalSearchItem[],
  locale?: SupportedLocale
): GlobalSearchProvider {
  const active = locale ?? getActiveLocale();
  const groupLabel = translateKeyStrict('common:search.groupMenus', active) ?? '菜单';
  return {
    id: 'menus',
    label: groupLabel,
    search: (query) => filterMenuSearchItems(items, query),
  };
}
