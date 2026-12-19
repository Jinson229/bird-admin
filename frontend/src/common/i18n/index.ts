import i18next, { type i18n as I18nInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { setActiveLocale } from './localeBridge';
import enUSCommon from './locales/en-US';
import zhCNCommon from './locales/zh-CN';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  normalizeSupportedLocale,
  SUPPORTED_LOCALES,
  type ModuleLocales,
  type SupportedLocale,
} from './types';

export * from './types';
export { getActiveLocale, setActiveLocale } from './localeBridge';

export interface ModuleLocaleSource {
  readonly name: string;
  readonly locales?: ModuleLocales;
}

/** 安全读取 localStorage 中的已持久化语言偏好（容错隐身模式/存储异常/非法值）。 */
export function readStoredLocale(): SupportedLocale | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return normalizeSupportedLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** 安全持久化语言偏好到 localStorage。 */
export function persistLocale(locale: SupportedLocale): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    // 忽略浏览器隐私模式或配额导致的存储异常
  }
}

/** 从浏览器 navigator.language 推断初始语言（en 前缀映射 en-US，其余回退 zh-CN）。 */
export function detectBrowserLocale(navigatorLang?: string): SupportedLocale {
  const candidate =
    navigatorLang ??
    (typeof navigator !== 'undefined' ? navigator.language : undefined);
  const normalized = normalizeSupportedLocale(candidate);
  return normalized === 'en-US' ? 'en-US' : DEFAULT_LOCALE;
}

/**
 * 解析初始活动语言：
 * 1. localStorage 已持久化有效偏好优先；
 * 2. 否则按浏览器语言（en* -> en-US，其余 -> zh-CN）；
 * 3. 测试环境（jsdom 默认 navigator.language 多为 en-US）可通过显式参数或环境判定保持确定性。
 */
export function resolveInitialLocale(options?: {
  stored?: string | null;
  navigatorLanguage?: string;
}): SupportedLocale {
  const stored =
    options && 'stored' in options
      ? normalizeSupportedLocale(options.stored)
      : readStoredLocale();
  if (stored !== null) {
    return stored;
  }
  return detectBrowserLocale(options?.navigatorLanguage);
}

/** 同步文档根元素 <html lang="..."> 属性。 */
export function syncDocumentLang(locale: SupportedLocale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

const initialLocale = resolveInitialLocale();
setActiveLocale(initialLocale);
syncDocumentLang(initialLocale);

export const i18n: I18nInstance = i18next.createInstance();

void i18n.use(initReactI18next).init({
  lng: initialLocale,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: [...SUPPORTED_LOCALES],
  defaultNS: 'common',
  ns: ['common'],
  resources: {
    'zh-CN': {
      common: zhCNCommon,
    },
    'en-US': {
      common: enUSCommon,
    },
  },
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
  initAsync: false,
});

/**
 * 由统一模块装配层调用，将各业务模块显式导出的 locales 注册到以模块名命名的独立命名空间中，
 * 确保 src/common/i18n/ 绝不反向导入任何 src/modules/* 内部实现。
 */
export function registerModuleLocales(
  modules: readonly ModuleLocaleSource[],
  instance: I18nInstance = i18n
): void {
  for (const mod of modules) {
    if (!mod.locales) {
      continue;
    }
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = mod.locales[locale];
      if (!bundle) {
        continue;
      }
      instance.addResourceBundle(locale, mod.name, bundle, true, true);
    }
  }
}

/**
 * 同步切换语言（先同步更新 localeBridge、localStorage 与 <html lang>，再通知 i18next），
 * 保证同一渲染周期内由 React 状态触发的网络请求与 refreshUser() 均携带最新 Accept-Language。
 */
export function applyLocaleChange(
  nextLocale: SupportedLocale,
  options?: { persist?: boolean; instance?: I18nInstance }
): SupportedLocale {
  const normalized = normalizeSupportedLocale(nextLocale) ?? DEFAULT_LOCALE;
  const targetInstance = options?.instance ?? i18n;
  setActiveLocale(normalized);
  if (options?.persist !== false) {
    persistLocale(normalized);
  }
  syncDocumentLang(normalized);
  if (targetInstance.language !== normalized) {
    void targetInstance.changeLanguage(normalized);
  }
  return normalized;
}

/**
 * 显式按目标语言翻译任意命名空间键（缺失时返回 null，绝不暴露原始翻译键名），
 * 供整棵导航展示树纯解析器与路由标题回退统一使用。
 */
export function translateKeyStrict(
  key: string,
  locale: SupportedLocale,
  instance: I18nInstance = i18n
): string | null {
  const trimmed = key.trim();
  if (trimmed === '') {
    return null;
  }
  if (!instance.exists(trimmed, { lng: locale, fallbackLng: false })) {
    return null;
  }
  const translated = instance.t(trimmed, { lng: locale, fallbackLng: false });
  if (typeof translated !== 'string') {
    return null;
  }
  const result = translated.trim();
  return result !== '' ? result : null;
}
