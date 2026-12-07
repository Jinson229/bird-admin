import type { ModuleDefinition } from '@/common/module/types';
import { opsMenus, opsPermissions, opsRoutes } from './routes';

/**
 * ops 运维管理前端模块唯一对外出口，供 src/modules/index.ts 显式装配。
 */
export const opsModule: ModuleDefinition = {
  name: 'ops',
  routes: opsRoutes,
  menus: opsMenus,
  permissions: opsPermissions,
};
