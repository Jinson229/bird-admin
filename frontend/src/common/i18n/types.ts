export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: SupportedLocale = 'zh-CN';

export const LOCALE_STORAGE_KEY = 'bird_admin_locale';

export type LocaleResourceMap = Readonly<Record<string, unknown>>;

/** 业务模块显式导出的多语言资源包（中/英文）。 */
export type ModuleLocales = Readonly<Record<SupportedLocale, LocaleResourceMap>>;

/**
 * 将任意 BCP-47 / 下划线语言字符串归一化为前端受支持语言；不受支持或空值返回 null。
 */
export function normalizeSupportedLocale(raw: string | null | undefined): SupportedLocale | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  // 仅取首段标签（兼容 Accept-Language 列表格式如 en-US,en;q=0.9）
  const firstSegment = trimmed.split(',')[0]?.split(';')[0]?.trim() ?? '';
  if (firstSegment === '' || firstSegment.length > 35) {
    return null;
  }
  if (!/^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/.test(firstSegment)) {
    return null;
  }
  const primary = firstSegment.toLowerCase().replace(/_/g, '-').split('-')[0];
  if (primary === 'en') {
    return 'en-US';
  }
  if (primary === 'zh') {
    return 'zh-CN';
  }
  return null;
}
