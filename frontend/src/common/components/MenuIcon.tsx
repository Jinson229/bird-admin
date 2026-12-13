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
  User,
  Users,
} from 'lucide-react';

export interface MenuIconProps {
  name?: string | null;
  className?: string;
}

/**
 * 显式白名单动态菜单图标渲染组件（兼容 React 19 static-components 静态分析，未知或空图标安全回退 FolderKanban）。
 */
export function MenuIcon({ name, className }: MenuIconProps) {
  switch (name) {
    case 'LayoutDashboard':
      return <LayoutDashboard className={className} aria-hidden="true" />;
    case 'Settings':
      return <Settings className={className} aria-hidden="true" />;
    case 'Users':
      return <Users className={className} aria-hidden="true" />;
    case 'User':
      return <User className={className} aria-hidden="true" />;
    case 'Building2':
      return <Building2 className={className} aria-hidden="true" />;
    case 'Menu':
      return <Menu className={className} aria-hidden="true" />;
    case 'Shield':
      return <Shield className={className} aria-hidden="true" />;
    case 'FolderKanban':
      return <FolderKanban className={className} aria-hidden="true" />;
    case 'FileText':
      return <FileText className={className} aria-hidden="true" />;
    case 'KeyRound':
      return <KeyRound className={className} aria-hidden="true" />;
    case 'Lock':
      return <Lock className={className} aria-hidden="true" />;
    case 'Layers':
      return <Layers className={className} aria-hidden="true" />;
    case 'Database':
      return <Database className={className} aria-hidden="true" />;
    case 'Activity':
      return <Activity className={className} aria-hidden="true" />;
    case 'Bell':
      return <Bell className={className} aria-hidden="true" />;
    case 'ClipboardList':
      return <ClipboardList className={className} aria-hidden="true" />;
    case 'SlidersHorizontal':
      return <SlidersHorizontal className={className} aria-hidden="true" />;
    default:
      return <FolderKanban className={className} aria-hidden="true" />;
  }
}
