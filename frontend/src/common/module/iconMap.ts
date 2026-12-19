import type { SupportedLocale } from '@/common/i18n/types';
import {
  Activity,
  Bell,
  Building2,
  ClipboardList,
  Database,
  FileText,
  FolderKanban,
  KeyRound,
  Layers,
  LayoutDashboard,
  Lock,
  Menu,
  Settings,
  Shield,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from 'lucide-react';

/**
 * 前后端共享的白名单图标映射表（与后端 ModuleRegistry::MENU_ICON_WHITELIST 严格一致）。
 * 采用显式静态映射替代动态字符串加载，保证 TypeScript 静态可追踪与树摇优化。
 */
export const MENU_ICON_MAP = {
  LayoutDashboard,
  Settings,
  Users,
  Building2,
  Menu,
  Shield,
  FolderKanban,
  FileText,
  KeyRound,
  Lock,
  Layers,
  Database,
  Activity,
  Bell,
  ClipboardList,
  SlidersHorizontal,
} as const satisfies Record<string, LucideIcon>;

export type MenuIconName = keyof typeof MENU_ICON_MAP;

export const MENU_ICON_NAMES = Object.keys(MENU_ICON_MAP) as readonly MenuIconName[];

export const MENU_ICON_LABELS: Readonly<Record<MenuIconName, string>> = {
  LayoutDashboard: '仪表盘 (LayoutDashboard)',
  Settings: '系统设置 (Settings)',
  Users: '用户管理 (Users)',
  Building2: '组织部门 (Building2)',
  Menu: '导航菜单 (Menu)',
  Shield: '安全权限 (Shield)',
  FolderKanban: '目录分组 (FolderKanban)',
  FileText: '文档日志 (FileText)',
  KeyRound: '密钥认证 (KeyRound)',
  Lock: '访问锁定 (Lock)',
  Layers: '层级架构 (Layers)',
  Database: '数据存储 (Database)',
  Activity: '运行监控 (Activity)',
  Bell: '消息通知 (Bell)',
  ClipboardList: '任务清单 (ClipboardList)',
  SlidersHorizontal: '参数配置 (SlidersHorizontal)',
};

export const MENU_ICON_LABELS_EN: Readonly<Record<MenuIconName, string>> = {
  LayoutDashboard: 'Dashboard (LayoutDashboard)',
  Settings: 'Settings (Settings)',
  Users: 'Users (Users)',
  Building2: 'Organization (Building2)',
  Menu: 'Navigation Menu (Menu)',
  Shield: 'Security & Roles (Shield)',
  FolderKanban: 'Directory (FolderKanban)',
  FileText: 'Documents & Logs (FileText)',
  KeyRound: 'Auth & Keys (KeyRound)',
  Lock: 'Access Lock (Lock)',
  Layers: 'Layers (Layers)',
  Database: 'Database (Database)',
  Activity: 'Monitoring (Activity)',
  Bell: 'Notifications (Bell)',
  ClipboardList: 'Audit List (ClipboardList)',
  SlidersHorizontal: 'Configuration (SlidersHorizontal)',
};

/** 按当前语言返回白名单图标的可读展示名称。 */
export function getMenuIconLabel(iconName: MenuIconName, locale: SupportedLocale): string {
  return locale === 'en-US' ? MENU_ICON_LABELS_EN[iconName] : MENU_ICON_LABELS[iconName];
}

/**
 * 根据后端下发的图标名称返回对应 Lucide 组件；未知或空图标安全回退至 FolderKanban。
 */
export function resolveMenuIcon(iconName?: string | null): LucideIcon {
  if (!iconName) {
    return FolderKanban;
  }
  if (Object.prototype.hasOwnProperty.call(MENU_ICON_MAP, iconName)) {
    return MENU_ICON_MAP[iconName as MenuIconName];
  }
  return FolderKanban;
}
