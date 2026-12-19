import { registerModuleLocales } from '@/common/i18n';
import type { ModuleDefinition } from '@/common/module/types';
import { opsModule } from './ops';
import { systemModule } from './system';

/**
 * 前端业务模块唯一装配入口：仅导入各模块顶层 index.ts 公开导出，供应用启动期构建模块注册表并注册模块多语言命名空间。
 */
export const appModules: readonly ModuleDefinition[] = [systemModule, opsModule];

registerModuleLocales(appModules);
