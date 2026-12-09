import type { AuthMenuNode } from '@/common/auth/AuthProvider';
import { normalizeRoutePath } from '@/common/module/registry';
import type { ModuleRegistry } from '@/common/module/types';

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

/**
 * 在后端下发的动态菜单树中按规范化路径查找匹配的页面菜单节点（仅匹配 type=2 页面菜单）。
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
 * 在后端下发的动态菜单树中按规范化路径查找页面标题（仅匹配 type=2 页面菜单）。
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
 * 1. 公开路由（如 /login）-> 注册标题或「登录」；
 * 2. 根路径 / -> 「控制台」+ LayoutDashboard 图标（与侧边栏和面包屑命名完全一致）；
 * 3. 已注册受保护路由 -> 无权时返「无权访问」，有权时优先动态菜单标题与图标，缺失回退路由注册元数据；
 * 4. 未注册地址 -> 「页面不存在」。
 */
export function resolveRouteMeta(options: {
  pathname: string;
  registry: ModuleRegistry;
  dynamicMenus?: readonly AuthMenuNode[];
  isAuthenticated: boolean;
  hasPermission: (code?: string) => boolean;
}): ResolvedRouteMeta {
  const normalizedPath = normalizeRoutePath(options.pathname);

  // 1. 优先匹配独立公开路由（如 /login）
  for (const pub of options.registry.publicRoutes) {
    if (normalizeRoutePath(pub.path) === normalizedPath) {
      const fallback = normalizedPath === '/login' ? PAGE_TITLE_LOGIN : normalizedPath;
      return {
        normalizedPath,
        title: pub.title?.trim() || fallback,
        icon: pub.icon ?? null,
        kind: 'public',
      };
    }
  }

  // 2. 内置根路径「控制台」
  if (normalizedPath === '/') {
    return {
      normalizedPath: '/',
      title: PAGE_TITLE_DASHBOARD,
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
      title: PAGE_TITLE_NOT_FOUND,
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
      title: PAGE_TITLE_FORBIDDEN,
      icon: null,
      kind: 'forbidden',
      permission: matchedRoute.permission,
    };
  }

  const dynamicNode = findDynamicMenuNode(options.dynamicMenus, normalizedPath);
  const dynamicTitle =
    dynamicNode && dynamicNode.title.trim() !== '' ? dynamicNode.title.trim() : null;
  const staticMenuTitle = options.registry.menus.find(
    (item) => normalizeRoutePath(item.path) === normalizedPath
  )?.label;
  const pureTitle =
    dynamicTitle ?? matchedRoute.title?.trim() ?? staticMenuTitle?.trim() ?? normalizedPath;
  const resolvedIcon = dynamicNode?.icon ?? matchedRoute.icon ?? null;

  return {
    normalizedPath,
    title: pureTitle,
    icon: resolvedIcon,
    kind: 'protected',
    permission: matchedRoute.permission,
  };
}
