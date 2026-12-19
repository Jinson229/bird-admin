import type { AuthMenuNode } from '@/common/auth/AuthProvider';
import { translateKeyStrict, type SupportedLocale } from '@/common/i18n';
import { normalizeRoutePath } from '@/common/module/registry';
import type { AppRouteDefinition, MenuItemDefinition, ModuleRegistry } from '@/common/module/types';

export interface ResolveDisplayNavigationTreeOptions {
  /** 后端权威认证菜单树（undefined 表示未提供，[] 表示无动态菜单）。 */
  readonly menus?: readonly AuthMenuNode[];
  /** 当前权威菜单载荷所属语言（null 表示兼容夹具未提供，默认视为与当前语言匹配）。 */
  readonly menusLocale?: SupportedLocale | null;
  /** 当前前端活动语言。 */
  readonly currentLocale: SupportedLocale;
  /** 模块注册表（提供只读 menuTitleKeys、routes 与静态 menus 译文键，绝不用于新增或重构节点）。 */
  readonly registry: ModuleRegistry;
}

function buildRouteByPathMap(
  routes: readonly AppRouteDefinition[]
): ReadonlyMap<string, AppRouteDefinition> {
  const map = new Map<string, AppRouteDefinition>();
  for (const route of routes) {
    map.set(normalizeRoutePath(route.path), route);
  }
  return map;
}

function buildStaticMenuByPathMap(
  menus: readonly MenuItemDefinition[]
): ReadonlyMap<string, MenuItemDefinition> {
  const map = new Map<string, MenuItemDefinition>();
  for (const item of menus) {
    map.set(normalizeRoutePath(item.path), item);
  }
  return map;
}

function resolvePageFallbackTitle(
  routePath: string | null,
  currentLocale: SupportedLocale,
  routeMap: ReadonlyMap<string, AppRouteDefinition>,
  staticMenuMap: ReadonlyMap<string, MenuItemDefinition>
): string | null {
  if (!routePath) {
    return null;
  }
  const normalized = normalizeRoutePath(routePath);
  const matchedRoute = routeMap.get(normalized);
  if (matchedRoute?.titleKey) {
    const translated = translateKeyStrict(matchedRoute.titleKey, currentLocale);
    if (translated) {
      return translated;
    }
  }
  const matchedStaticMenu = staticMenuMap.get(normalized);
  if (matchedStaticMenu?.labelKey) {
    const translated = translateKeyStrict(matchedStaticMenu.labelKey, currentLocale);
    if (translated) {
      return translated;
    }
  }
  return null;
}

/**
 * 整棵认证导航展示树纯解析器（单一真相源）：
 * - 严禁修改原始 AuthMenuNode 或伪造 menusLocale；
 * - 严格保留后端树的层级、顺序、id、code、type、routePath、permissionCode、icon、sort 与空树语义；
 * - 标题解析优先级：
 *   1. `menusLocale` 为 null 或等于 `currentLocale`：直接使用后端 `node.title`；
 *   2. 载荷语言失配且 `node.isCustomTitle === true`：保留运维手工改名 / 自定义菜单 `node.title`；
 *   3. 载荷语言失配且非手工改名：
 *      a) 先按 `node.code` 查 `registry.menuTitleKeys[code]` 在 `currentLocale` 下的严格译文（目录无需路由）；
 *      b) 页面节点（type=2）再尝试目标语言下的已注册路由 `titleKey` / 静态菜单 `labelKey`；
 *      c) 全部缺失时回退原后端 `node.title`，绝不暴露空标题或原始翻译键名。
 */
export function resolveDisplayNavigationTree(
  options: ResolveDisplayNavigationTreeOptions
): readonly AuthMenuNode[] | undefined {
  const { menus, menusLocale, currentLocale, registry } = options;
  if (menus === undefined) {
    return undefined;
  }
  if (menus.length === 0) {
    return menus;
  }

  const isLocaleMatched = menusLocale == null || menusLocale === currentLocale;
  if (isLocaleMatched) {
    return menus;
  }

  const routeMap = buildRouteByPathMap(registry.routes);
  const staticMenuMap = buildStaticMenuByPathMap(registry.menus);

  const transformNodes = (nodes: readonly AuthMenuNode[]): readonly AuthMenuNode[] =>
    nodes.map((node) => {
      const nextChildren = node.children.length > 0 ? transformNodes(node.children) : node.children;
      let nextTitle = node.title;

      if (node.isCustomTitle !== true) {
        const mappedKey = registry.menuTitleKeys[node.code];
        const byCode = mappedKey ? translateKeyStrict(mappedKey, currentLocale) : null;
        if (byCode) {
          nextTitle = byCode;
        } else if (node.type === 2) {
          const byRoute = resolvePageFallbackTitle(
            node.routePath,
            currentLocale,
            routeMap,
            staticMenuMap
          );
          if (byRoute) {
            nextTitle = byRoute;
          }
        }
      }

      if (nextTitle === node.title && nextChildren === node.children) {
        return node;
      }

      return {
        ...node,
        title: nextTitle,
        children: nextChildren,
      };
    });

  return transformNodes(menus);
}

/** 按当前语言解析单条已注册路由或静态菜单的纯名称（优先 titleKey/labelKey，缺失回退静态原文）。 */
export function resolveLocalizedRouteTitle(
  route: AppRouteDefinition | undefined,
  staticMenu: MenuItemDefinition | undefined,
  locale: SupportedLocale
): string | null {
  if (route?.titleKey) {
    const translated = translateKeyStrict(route.titleKey, locale);
    if (translated) {
      return translated;
    }
  }
  if (staticMenu?.labelKey) {
    const translated = translateKeyStrict(staticMenu.labelKey, locale);
    if (translated) {
      return translated;
    }
  }
  if (route?.title && route.title.trim() !== '') {
    return route.title.trim();
  }
  if (staticMenu?.label && staticMenu.label.trim() !== '') {
    return staticMenu.label.trim();
  }
  return null;
}
