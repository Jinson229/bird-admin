import type { ModuleDefinition } from '@/common/module/types';
import {
  systemAccountActions,
  systemMenus,
  systemPermissions,
  systemPublicRoutes,
  systemRoutes,
} from './routes';

/**
 * system 核心前端模块唯一对外出口，供 src/modules/index.ts 显式装配。
 */
export const systemModule: ModuleDefinition = {
  name: 'system',
  routes: systemRoutes,
  publicRoutes: systemPublicRoutes,
  menus: systemMenus,
  accountActions: systemAccountActions,
  permissions: systemPermissions,
};
