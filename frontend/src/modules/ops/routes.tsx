import type { AppRouteDefinition, MenuItemDefinition } from '@/common/module/types';
import { LoginLogsPage } from './pages/LoginLogsPage';
import { OperationLogsPage } from './pages/OperationLogsPage';
import { ServerMonitorPage } from './pages/ServerMonitorPage';

export const opsPermissions: readonly string[] = [
  'ops:login-log:list',
  'ops:login-log:view',
  'ops:operation-log:list',
  'ops:operation-log:view',
  'ops:server:view',
];

export const opsRoutes: readonly AppRouteDefinition[] = [
  {
    path: '/ops/login-logs',
    title: '登录日志',
    titleKey: 'ops:routes.loginLogs',
    icon: 'KeyRound',
    permission: 'ops:login-log:list',
    element: <LoginLogsPage />,
  },
  {
    path: '/ops/operation-logs',
    title: '操作日志',
    titleKey: 'ops:routes.operationLogs',
    icon: 'ClipboardList',
    permission: 'ops:operation-log:list',
    element: <OperationLogsPage />,
  },
  {
    path: '/ops/server',
    title: '服务监控',
    titleKey: 'ops:routes.server',
    icon: 'Database',
    permission: 'ops:server:view',
    element: <ServerMonitorPage />,
  },
];

export const opsMenus: readonly MenuItemDefinition[] = [
  {
    key: 'ops-login-logs',
    label: '登录日志',
    labelKey: 'ops:menus.loginLogs',
    path: '/ops/login-logs',
    permission: 'ops:login-log:list',
    order: 40,
  },
  {
    key: 'ops-operation-logs',
    label: '操作日志',
    labelKey: 'ops:menus.operationLogs',
    path: '/ops/operation-logs',
    permission: 'ops:operation-log:list',
    order: 50,
  },
  {
    key: 'ops-server',
    label: '服务监控',
    labelKey: 'ops:menus.server',
    path: '/ops/server',
    permission: 'ops:server:view',
    order: 60,
  },
];

/** ops 模块全部内置导航目录与页面 code -> 命名空间标题键映射（含无路由目录 ops）。 */
export const opsMenuTitleKeys: Readonly<Record<string, string>> = {
  ops: 'ops:menus.ops',
  'ops.login_logs': 'ops:menus.loginLogs',
  'ops.operation_logs': 'ops:menus.operationLogs',
  'ops.server': 'ops:menus.server',
};
