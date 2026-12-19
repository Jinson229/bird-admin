import type {
  AccountActionDefinition,
  AppRouteDefinition,
  MenuItemDefinition,
} from '@/common/module/types';
import { DeptsPage } from './pages/DeptsPage';
import { LoginPage } from './pages/LoginPage';
import { MenusPage } from './pages/MenusPage';
import { ProfilePage } from './pages/ProfilePage';
import { RolesPage } from './pages/RolesPage';
import { UsersPage } from './pages/UsersPage';

export const systemPermissions: readonly string[] = [
  'system:user:list',
  'system:user:view',
  'system:user:create',
  'system:user:update',
  'system:user:reset-password',
  'system:user:kick',
  'system:user:delete',
  'system:dept:list',
  'system:dept:view',
  'system:dept:create',
  'system:dept:update',
  'system:dept:delete',
  'system:menu:list',
  'system:menu:view',
  'system:menu:create',
  'system:menu:update',
  'system:menu:delete',
  'system:menu:sync',
  'system:role:list',
  'system:role:view',
  'system:role:create',
  'system:role:update',
  'system:role:delete',
];

export const systemPublicRoutes: readonly AppRouteDefinition[] = [
  {
    path: '/login',
    title: '登录',
    titleKey: 'system:routes.login',
    element: <LoginPage />,
    requireAuth: false,
  },
];

export const systemRoutes: readonly AppRouteDefinition[] = [
  {
    path: '/system/users',
    title: '管理员管理',
    titleKey: 'system:routes.users',
    icon: 'Users',
    permission: 'system:user:list',
    element: <UsersPage />,
  },
  {
    path: '/system/roles',
    title: '角色管理',
    titleKey: 'system:routes.roles',
    icon: 'Shield',
    permission: 'system:role:list',
    element: <RolesPage />,
  },
  {
    path: '/system/depts',
    title: '部门管理',
    titleKey: 'system:routes.depts',
    icon: 'Building2',
    permission: 'system:dept:list',
    element: <DeptsPage />,
  },
  {
    path: '/system/menus',
    title: '菜单管理',
    titleKey: 'system:routes.menus',
    icon: 'Menu',
    permission: 'system:menu:list',
    element: <MenusPage />,
  },
  {
    path: '/profile',
    title: '个人中心',
    titleKey: 'system:routes.profile',
    icon: 'User',
    element: <ProfilePage />,
  },
];

export const systemMenus: readonly MenuItemDefinition[] = [
  {
    key: 'system-users',
    label: '管理员管理',
    labelKey: 'system:menus.users',
    path: '/system/users',
    permission: 'system:user:list',
    order: 10,
  },
  {
    key: 'system-roles',
    label: '角色管理',
    labelKey: 'system:menus.roles',
    path: '/system/roles',
    permission: 'system:role:list',
    order: 15,
  },
  {
    key: 'system-depts',
    label: '部门管理',
    labelKey: 'system:menus.depts',
    path: '/system/depts',
    permission: 'system:dept:list',
    order: 20,
  },
  {
    key: 'system-menus',
    label: '菜单管理',
    labelKey: 'system:menus.menus',
    path: '/system/menus',
    permission: 'system:menu:list',
    order: 30,
  },
];

export const systemAccountActions: readonly AccountActionDefinition[] = [
  {
    key: 'system-profile',
    label: '个人中心',
    labelKey: 'system:menus.profile',
    icon: 'User',
    order: 10,
    to: '/profile',
  },
];

/** system 模块全部内置导航目录与页面 code -> 命名空间标题键映射（含无路由目录 system）。 */
export const systemMenuTitleKeys: Readonly<Record<string, string>> = {
  system: 'system:menus.system',
  'system.users': 'system:menus.users',
  'system.depts': 'system:menus.depts',
  'system.menus': 'system:menus.menus',
  'system.roles': 'system:menus.roles',
};
