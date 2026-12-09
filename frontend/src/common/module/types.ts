import type { ReactNode } from 'react';

/**
 * 前端业务模块显式契约定义（受保护路由、独立公开路由、菜单、顶栏账号操作与权限码），
 * 由各模块 index.ts 导出并经 src/modules/index.ts 统一装配注册。
 */
export interface AppRouteDefinition {
  path: string;
  /** 纯页面名称（用于标签与浏览器文档标题，不含系统名后缀，动态菜单未匹配时作为回退）。 */
  title?: string;
  /** 白名单页面图标名称（用于多标签图标展示，动态菜单未提供图标时作为回退）。 */
  icon?: string;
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

export interface AccountActionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 顶栏账号菜单扩展操作项（如修改个人密码），由业务模块注册、布局壳层统一消费，避免 app 直引业务模块。 */
export interface AccountActionDefinition {
  key: string;
  label: string;
  order?: number;
  renderDialog: (props: AccountActionDialogProps) => ReactNode;
}

export interface ModuleDefinition {
  name: string;
  routes: readonly AppRouteDefinition[];
  /** 脱离管理后台侧边栏布局的独立公开路由（如 /login）。 */
  publicRoutes?: readonly AppRouteDefinition[];
  menus: readonly MenuItemDefinition[];
  /** 注册到顶栏账号区的扩展操作弹窗项。 */
  accountActions?: readonly AccountActionDefinition[];
  permissions: readonly string[];
}

export interface ModuleRegistry {
  modules: readonly ModuleDefinition[];
  routes: readonly AppRouteDefinition[];
  publicRoutes: readonly AppRouteDefinition[];
  menus: readonly MenuItemDefinition[];
  accountActions: readonly AccountActionDefinition[];
  permissions: readonly string[];
  getAccessibleMenus: (hasPermission: (code?: string) => boolean) => MenuItemDefinition[];
}
