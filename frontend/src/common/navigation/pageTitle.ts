import type { AuthMenuNode } from '@/common/auth/AuthProvider';
import { getActiveLocale, translateKeyStrict, type SupportedLocale } from '@/common/i18n';
import { normalizeRoutePath } from '@/common/module/registry';
import type { ModuleRegistry } from '@/common/module/types';
import { resolveDisplayNavigationTree, resolveLocalizedRouteTitle } from './displayMenus';

export const PAGE_TITLE_DASHBOARD = '控制台';
export const PAGE_ICON_DASHBOARD = 'LayoutDashboard';
export const PAGE_TITLE_LOGIN = '登录';
export const PAGE_TITLE_NOT_FOUND = '页面不存在';
export const PAGE_TITLE_FORBIDDEN = '无权访问';

export type ResolvedRouteKind = 'public' | 'dashboard' | 'protected' | 'forbidden' | 'not_found';

export interface ResolvedRouteMeta {
  readonly normalizedPath: string;
  readonly title: string;
  readonly icon?: string | null;
  readonly kind: ResolvedRouteKind;
  readonly permission?: string;
}

/** 按目标语言解析特殊页面（控制台/登录/404/无权访问）纯标题。 */
export function resolveSpecialPageTitle(
  key: 'dashboard' | 'login' | 'notFound' | 'forbidden',
  locale: SupportedLocale
): string {
  const translated = translateKeyStrict(`common:nav.${key}`, locale);
  if (translated) {
    return translated;
  }
  switch (key) {
    case 'dashboard':
      return PAGE_TITLE_DASHBOARD;
    case 'login':
      return PAGE_TITLE_LOGIN;
    case 'notFound':
      return PAGE_TITLE_NOT_FOUND;
    case 'forbidden':
      return PAGE_TITLE_FORBIDDEN;
  }
}

/**
 * 在展示导航菜单树中按规范化路径查找匹配的页面菜单节点（仅匹配 type=2 页面菜单）。
 */
export function findDynamicMenuNode(
  nodes: readonly AuthMenuNode[] | undefined,
  normalizedPathname: string
): AuthMenuNode | null {
  if (!nodes || nodes.length === 0) {
    return null;
  }

  for (const node of nodes) {
    if (node.type === 2 && node.routePath) {
      if (normalizeRoutePath(node.routePath) === normalizedPathname) {
        return node;
      }
    }
    if (node.children.length > 0) {
      const childHit = findDynamicMenuNode(node.children, normalizedPathname);
      if (childHit !== null) {
        return childHit;
      }
    }
  }

  return null;
}

/**
 * 在展示导航菜单树中按规范化路径查找页面标题（仅匹配 type=2 页面菜单）。
 */
export function findDynamicMenuTitle(
  nodes: readonly AuthMenuNode[] | undefined,
  normalizedPathname: string
): string | null {
  const matched = findDynamicMenuNode(nodes, normalizedPathname);
  if (!matched) {
    return null;
  }
  const trimmed = matched.title.trim();
  return trimmed !== '' ? trimmed : null;
}

/**
 * 统一解析当前路由的纯页面名称、图标与访问语义（不拼接系统名后缀）：
 * 1. 公开路由（如 /login）-> 注册 titleKey/title 或当前语言「登录 / Sign In」；
 * 2. 根路径 / -> 当前语言「控制台 / Dashboard」+ LayoutDashboard 图标；
 * 3. 已注册受保护路由 -> 无权时返当前语言「无权访问 / Access Denied」；有权时优先使用经
 *    resolveDisplayNavigationTree 解析后的整棵导航展示树匹配节点标题（载荷匹配优先后端标题，
 *    载荷失配保留手工改名并按 code/路由译文降级），无匹配菜单时回退注册路由多语言标题；
 * 4. 未注册地址 -> 当前语言「页面不存在 / Page Not Found」。
 */
export function resolveRouteMeta(options: {
  pathname: string;
  registry: ModuleRegistry;
  dynamicMenus?: readonly AuthMenuNode[];
  /** 已提前解析的展示树（可选；传入时直接复用避免重复遍历）。 */
  displayMenus?: readonly AuthMenuNode[];
  menusLocale?: SupportedLocale | null;
  locale?: SupportedLocale;
  isAuthenticated: boolean;
  hasPermission: (code?: string) => boolean;
}): ResolvedRouteMeta {
  const normalizedPath = normalizeRoutePath(options.pathname);
  const currentLocale = options.locale ?? getActiveLocale();

  // 1. 优先匹配独立公开路由（如 /login）
  for (const pub of options.registry.publicRoutes) {
    if (normalizeRoutePath(pub.path) === normalizedPath) {
      const fallback =
        normalizedPath === '/login'
          ? resolveSpecialPageTitle('login', currentLocale)
          : normalizedPath;
      const pubTitle = resolveLocalizedRouteTitle(pub, undefined, currentLocale);
      return {
        normalizedPath,
        title: pubTitle ?? fallback,
        icon: pub.icon ?? null,
        kind: 'public',
      };
    }
  }

  // 2. 内置根路径「控制台 / Dashboard」
  if (normalizedPath === '/') {
    return {
      normalizedPath: '/',
      title: resolveSpecialPageTitle('dashboard', currentLocale),
      icon: PAGE_ICON_DASHBOARD,
      kind: 'dashboard',
    };
  }

  // 3. 受保护业务路由
  const matchedRoute = options.registry.routes.find(
    (route) => normalizeRoutePath(route.path) === normalizedPath
  );
  if (!matchedRoute) {
    return {
      normalizedPath,
      title: resolveSpecialPageTitle('notFound', currentLocale),
      icon: null,
      kind: 'not_found',
    };
  }

  if (
    options.isAuthenticated &&
    matchedRoute.permission &&
    !options.hasPermission(matchedRoute.permission)
  ) {
    return {
      normalizedPath,
      title: resolveSpecialPageTitle('forbidden', currentLocale),
      icon: null,
      kind: 'forbidden',
      permission: matchedRoute.permission,
    };
  }

  const effectiveDisplayMenus =
    options.displayMenus !== undefined
      ? options.displayMenus
      : resolveDisplayNavigationTree({
          menus: options.dynamicMenus,
          menusLocale: options.menusLocale,
          currentLocale,
          registry: options.registry,
        });

  const dynamicNode = findDynamicMenuNode(effectiveDisplayMenus, normalizedPath);
  const dynamicTitle =
    dynamicNode && dynamicNode.title.trim() !== '' ? dynamicNode.title.trim() : null;
  const matchedStaticMenu = options.registry.menus.find(
    (item) => normalizeRoutePath(item.path) === normalizedPath
  );
  const registeredTitle = resolveLocalizedRouteTitle(
    matchedRoute,
    matchedStaticMenu,
    currentLocale
  );

  const pureTitle = dynamicTitle ?? registeredTitle ?? normalizedPath;
  const resolvedIcon = dynamicNode?.icon ?? matchedRoute.icon ?? null;

  return {
    normalizedPath,
    title: pureTitle,
    icon: resolvedIcon,
    kind: 'protected',
    permission: matchedRoute.permission,
  };
}
