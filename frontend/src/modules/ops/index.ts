import { registerModuleLocales } from '@/common/i18n';
import type { ModuleDefinition } from '@/common/module/types';
import enUSOps from './locales/en-US';
import zhCNOps from './locales/zh-CN';
import { opsMenus, opsMenuTitleKeys, opsPermissions, opsRoutes } from './routes';

/**
 * ops 运维管理前端模块唯一对外出口，供 src/modules/index.ts 显式装配。
 */
export const opsModule: ModuleDefinition = {
  name: 'ops',
  routes: opsRoutes,
  menus: opsMenus,
  locales: {
    'zh-CN': zhCNOps,
    'en-US': enUSOps,
  },
  menuTitleKeys: opsMenuTitleKeys,
  permissions: opsPermissions,
};

registerModuleLocales([opsModule]);
