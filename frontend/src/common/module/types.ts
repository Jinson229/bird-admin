import type { ReactNode } from 'react';
import type { ModuleLocales } from '@/common/i18n/types';

/**
 * 前端业务模块显式契约定义（受保护路由、独立公开路由、菜单、顶栏账号操作、多语言资源与导航标题键映射、权限码），
 * 由各模块 index.ts 导出并经 src/modules/index.ts 统一装配注册。
 */
export interface AppRouteDefinition {
  path: string;
  /** 纯页面名称（用于标签与浏览器文档标题，不含系统名后缀，动态菜单未匹配时作为回退）。 */
  title?: string;
  /** 可选多语言标题键（含命名空间，如 `system:routes.users`），按当前活动语言动态解析纯页面名称。 */
  titleKey?: string;
  /** 白名单页面图标名称（用于多标签图标展示，动态菜单未提供图标时作为回退）。 */
  icon?: string;
  element: ReactNode;
  permission?: string;
  requireAuth?: boolean;
}

export interface MenuItemDefinition {
  key: string;
  label: string;
  /** 可选多语言标签键（含命名空间），按当前活动语言动态解析。 */
  labelKey?: string;
  path: string;
  permission?: string;
  order?: number;
}

export interface AccountActionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 账号菜单路由跳转型操作项（点击时走受提交锁保护的站内导航）。 */
export interface AccountLinkActionDefinition {
  key: string;
  label: string;
  /** 可选多语言标签键（含命名空间），按当前活动语言动态解析。 */
  labelKey?: string;
  icon?: string;
  order?: number;
  to: string;
  renderDialog?: never;
}

/** 账号菜单弹窗型操作项（点击时打开模块自带弹窗）。 */
export interface AccountDialogActionDefinition {
  key: string;
  label: string;
  /** 可选多语言标签键（含命名空间），按当前活动语言动态解析。 */
  labelKey?: string;
  icon?: string;
  order?: number;
  to?: never;
  renderDialog: (props: AccountActionDialogProps) => ReactNode;
}

/** 账号菜单扩展操作项（路由跳转或弹窗），由业务模块注册、布局壳层统一消费，避免 app 直引业务模块。 */
export type AccountActionDefinition =
  | AccountLinkActionDefinition
  | AccountDialogActionDefinition;

export interface ModuleDefinition {
  name: string;
  routes: readonly AppRouteDefinition[];
  /** 脱离管理后台侧边栏布局的独立公开路由（如 /login）。 */
  publicRoutes?: readonly AppRouteDefinition[];
  menus: readonly MenuItemDefinition[];
  /** 注册到顶栏账号区的扩展操作弹窗或跳转项。 */
  accountActions?: readonly AccountActionDefinition[];
  /** 模块显式导出的中/英文资源包，由装配层以模块名注册为独立命名空间。 */
  locales?: ModuleLocales;
  /** 内置导航目录/页面 `code` -> 命名空间标题键映射（如 `system` -> `system:menus.system`），用于载荷语言失配降级。 */
  menuTitleKeys?: Readonly<Record<string, string>>;
  permissions: readonly string[];
}

export interface ModuleRegistry {
  modules: readonly ModuleDefinition[];
  routes: readonly AppRouteDefinition[];
  publicRoutes: readonly AppRouteDefinition[];
  menus: readonly MenuItemDefinition[];
  accountActions: readonly AccountActionDefinition[];
  permissions: readonly string[];
  /** 聚合后的只读内置导航 `code` -> 命名空间标题键映射（启动期检测重复 code 报错）。 */
  menuTitleKeys: Readonly<Record<string, string>>;
  getAccessibleMenus: (hasPermission: (code?: string) => boolean) => MenuItemDefinition[];
}
