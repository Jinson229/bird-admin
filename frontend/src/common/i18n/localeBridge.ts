import { DEFAULT_LOCALE, normalizeSupportedLocale, type SupportedLocale } from './types';

/**
 * HTTP Client / SSE Client 与 I18nProvider 之间的无环显式桥接层：
 * setLocale() 必须先同步调用 setActiveLocale() 再触发 React / i18next 变更，
 * 确保同一渲染周期发起的所有新请求与 refreshUser() 均携带最新 Accept-Language。
 */
let activeLocale: SupportedLocale = DEFAULT_LOCALE;

export function getActiveLocale(): SupportedLocale {
  return activeLocale;
}

export function setActiveLocale(locale: SupportedLocale): void {
  activeLocale = normalizeSupportedLocale(locale) ?? DEFAULT_LOCALE;
}
