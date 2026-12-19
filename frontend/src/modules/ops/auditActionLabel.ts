import { i18n, registerModuleLocales } from '@/common/i18n';
import enUSOps from './locales/en-US';
import zhCNOps from './locales/zh-CN';

registerModuleLocales([
  { name: 'ops', locales: { 'zh-CN': zhCNOps, 'en-US': enUSOps } },
]);

/**
 * 翻译操作审计动作标识：
 * - 标准英文 key（如 `system.user.create`）按当前语言从 `ops:auditActions` 解析本地化名称；
 * - 历史中文文案（如 `新建管理员`）或未知动作标识安全回退原值显示，绝不返回空白或原始命名空间前缀。
 */
export function resolveAuditActionLabel(
  actionLabel: string | null | undefined,
  routeName?: string | null
): string {
  const raw = (actionLabel ?? '').trim();
  if (raw !== '') {
    const key = `ops:auditActions.${raw}`;
    if (i18n.exists(key, { keySeparator: false })) {
      return i18n.t(key, { keySeparator: false });
    }
    // 支持按嵌套路径 auditActions[raw] 查找（因 raw 本身含点号，如 system.user.create）
    const lng = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
    const bundle = i18n.getResourceBundle(lng, 'ops') as
      | { auditActions?: Record<string, string> }
      | undefined;
    const mapped = bundle?.auditActions?.[raw];
    if (typeof mapped === 'string' && mapped.trim() !== '') {
      return mapped;
    }
    return raw;
  }

  const fallbackRoute = (routeName ?? '').trim();
  return fallbackRoute !== '' ? fallbackRoute : '—';
}
