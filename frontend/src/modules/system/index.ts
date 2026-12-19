import { registerModuleLocales } from '@/common/i18n';
import type { ModuleDefinition } from '@/common/module/types';
import enUSSystem from './locales/en-US';
import zhCNSystem from './locales/zh-CN';
import {
  systemAccountActions,
  systemMenus,
  systemMenuTitleKeys,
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
  locales: {
    'zh-CN': zhCNSystem,
    'en-US': enUSSystem,
  },
  menuTitleKeys: systemMenuTitleKeys,
  permissions: systemPermissions,
};

// 兼容直接导入单模块页面的独立测试，保证 system 命名空间资源在模块加载时即已注册
registerModuleLocales([systemModule]);
