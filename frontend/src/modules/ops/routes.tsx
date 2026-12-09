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
    icon: 'KeyRound',
    permission: 'ops:login-log:list',
    element: <LoginLogsPage />,
  },
  {
    path: '/ops/operation-logs',
    title: '操作日志',
    icon: 'ClipboardList',
    permission: 'ops:operation-log:list',
    element: <OperationLogsPage />,
  },
  {
    path: '/ops/server',
    title: '服务监控',
    icon: 'Database',
    permission: 'ops:server:view',
    element: <ServerMonitorPage />,
  },
];

export const opsMenus: readonly MenuItemDefinition[] = [
  {
    key: 'ops-login-logs',
    label: '登录日志',
    path: '/ops/login-logs',
    permission: 'ops:login-log:list',
    order: 40,
  },
  {
    key: 'ops-operation-logs',
    label: '操作日志',
    path: '/ops/operation-logs',
    permission: 'ops:operation-log:list',
    order: 50,
  },
  {
    key: 'ops-server',
    label: '服务监控',
    path: '/ops/server',
    permission: 'ops:server:view',
    order: 60,
  },
];
