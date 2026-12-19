import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { I18nextProvider } from 'react-i18next';
import {
  applyLocaleChange,
  i18n,
  resolveInitialLocale,
  setActiveLocale,
  syncDocumentLang,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './index';

export interface LocaleContextValue {
  readonly locale: SupportedLocale;
  readonly setLocale: (next: SupportedLocale) => void;
  readonly supportedLocales: readonly SupportedLocale[];
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

export interface I18nProviderProps {
  readonly children: ReactNode;
  readonly initialLocale?: SupportedLocale;
}

/**
 * 前端多语言上下文提供器：
 * - 初始化与每次 setLocale() 严格先同步更新 localeBridge、localStorage 与 <html lang>，
 *   再驱动 i18next 与 React 状态更新，彻底杜绝切语言瞬间同渲染周期请求仍带旧 Accept-Language；
 * - 包裹 react-i18next 的 I18nextProvider，向外暴露显式 useLocale() Hook。
 */
export function I18nProvider({ children, initialLocale }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<SupportedLocale>(() => {
    const resolved = initialLocale ?? resolveInitialLocale();
    // 遵循 frontend/i18n 规范：初始化时同样将解析结果同步持久化至 localStorage 与 <html lang>
    applyLocaleChange(resolved, { persist: true });
    return resolved;
  });

  useEffect(() => {
    setActiveLocale(locale);
    syncDocumentLang(locale);
  }, [locale]);

  useEffect(() => {
    const onLanguageChanged = (lng: string) => {
      const normalized: SupportedLocale = lng === 'en-US' ? 'en-US' : 'zh-CN';
      setActiveLocale(normalized);
      syncDocumentLang(normalized);
      setLocaleState((prev) => (prev === normalized ? prev : normalized));
    };

    i18n.on('languageChanged', onLanguageChanged);
    return () => {
      i18n.off('languageChanged', onLanguageChanged);
    };
  }, []);

  const setLocale = useCallback((next: SupportedLocale) => {
    // 严格先同步更新 localeBridge、localStorage 与 <html lang>，再触发 i18next 与 React 状态
    const normalized = applyLocaleChange(next, { persist: true });
    setLocaleState(normalized);
  }, []);

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      setLocale,
      supportedLocales: SUPPORTED_LOCALES,
    }),
    [locale, setLocale]
  );

  return (
    <LocaleContext.Provider value={value}>
      <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (ctx) {
    return ctx;
  }

  // 允许未包裹 I18nProvider 的独立组件测试安全读取当前活动语言并切换
  const current: SupportedLocale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  return {
    locale: current,
    setLocale: (next: SupportedLocale) => {
      applyLocaleChange(next, { persist: true });
    },
    supportedLocales: SUPPORTED_LOCALES,
  };
}
