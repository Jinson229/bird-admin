import type {
  AccountActionDefinition,
  AppRouteDefinition,
  MenuItemDefinition,
} from '@/common/module/types';
import { ChangePasswordDialog } from './components/ChangePasswordDialog';
import { LoginPage } from './pages/LoginPage';
import { UsersPage } from './pages/UsersPage';

export const systemPermissions: readonly string[] = [
  'system:user:list',
  'system:user:view',
  'system:user:create',
  'system:user:update',
  'system:user:reset-password',
  'system:user:kick',
  'system:user:delete',
];

export const systemPublicRoutes: readonly AppRouteDefinition[] = [
  {
    path: '/login',
    element: <LoginPage />,
    requireAuth: false,
  },
];

export const systemRoutes: readonly AppRouteDefinition[] = [
  {
    path: '/system/users',
    permission: 'system:user:list',
    element: <UsersPage />,
  },
];

export const systemMenus: readonly MenuItemDefinition[] = [
  {
    key: 'system-users',
    label: '管理员管理',
    path: '/system/users',
    permission: 'system:user:list',
    order: 10,
  },
];

export const systemAccountActions: readonly AccountActionDefinition[] = [
  {
    key: 'system-change-password',
    label: '修改密码',
    order: 10,
    renderDialog: (props) => <ChangePasswordDialog {...props} />,
  },
];
