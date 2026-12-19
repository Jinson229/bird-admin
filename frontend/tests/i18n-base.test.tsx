import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyLocaleChange,
  getActiveLocale,
  i18n,
  LOCALE_STORAGE_KEY,
  normalizeSupportedLocale,
  resolveInitialLocale,
  translateKeyStrict,
} from '@/common/i18n';
import { I18nProvider, useLocale } from '@/common/i18n/I18nProvider';
import { LanguageSwitcher } from '@/common/i18n/LanguageSwitcher';

describe('frontend/i18n base', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'language', {
      writable: true,
      configurable: true,
      value: 'zh-CN',
    });
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('resolves initial locale with localStorage > navigator.language > zh-CN priority and ignores invalid values', () => {
    expect(resolveInitialLocale({ stored: null, navigatorLanguage: 'en-US' })).toBe('en-US');
    expect(resolveInitialLocale({ stored: null, navigatorLanguage: 'en-GB' })).toBe('en-US');
    expect(resolveInitialLocale({ stored: null, navigatorLanguage: 'zh-CN' })).toBe('zh-CN');
    expect(resolveInitialLocale({ stored: null, navigatorLanguage: 'ja-JP' })).toBe('zh-CN');
    expect(resolveInitialLocale({ stored: 'en-US', navigatorLanguage: 'zh-CN' })).toBe('en-US');
    expect(resolveInitialLocale({ stored: 'fr-FR', navigatorLanguage: 'en-GB' })).toBe('en-US');
    expect(resolveInitialLocale({ stored: 'fr-FR', navigatorLanguage: 'ja-JP' })).toBe('zh-CN');
    expect(normalizeSupportedLocale('en_US')).toBe('en-US');
    expect(normalizeSupportedLocale('zh_CN')).toBe('zh-CN');
    expect(normalizeSupportedLocale('../etc')).toBeNull();
  });

  it('falls back safely when localStorage throws', () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });

    Object.defineProperty(navigator, 'language', {
      writable: true,
      configurable: true,
      value: 'en-US',
    });

    expect(resolveInitialLocale()).toBe('en-US');
    expect(getItemSpy).toHaveBeenCalled();
  });

  it('updates localeBridge synchronously BEFORE i18n.changeLanguage and syncs localStorage and <html lang>', async () => {
    const observedBridgeDuringChange: string[] = [];
    const listener = () => {
      observedBridgeDuringChange.push(getActiveLocale());
    };
    i18n.on('languageChanged', listener);

    const observedInEffect: string[] = [];

    function Probe() {
      const { locale, setLocale } = useLocale();
      const { t } = useTranslation('common');

      useEffect(() => {
        observedInEffect.push(`${locale}:${getActiveLocale()}`);
      }, [locale]);

      return (
        <div>
          <span data-testid="greeting">{t('nav.dashboard')}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            to-en
          </button>
        </div>
      );
    }

    render(
      <I18nProvider initialLocale="zh-CN">
        <Probe />
        <LanguageSwitcher />
      </I18nProvider>
    );

    expect(document.documentElement.lang).toBe('zh-CN');
    expect(screen.getByTestId('greeting')).toHaveTextContent('控制台');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'to-en' }));

    expect(observedBridgeDuringChange).toEqual(['en-US']);
    expect(observedInEffect.at(-1)).toBe('en-US:en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');
    expect(screen.getByTestId('greeting')).toHaveTextContent('Dashboard');

    // Switch back via LanguageSwitcher dropdown
    await user.click(screen.getByRole('button', { name: 'Switch language' }));
    await user.click(await screen.findByRole('menuitem', { name: '简体中文' }));

    expect(getActiveLocale()).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(screen.getByTestId('greeting')).toHaveTextContent('控制台');

    i18n.off('languageChanged', listener);
  });

  it('translateKeyStrict returns null for missing keys instead of exposing raw key', () => {
    act(() => {
      applyLocaleChange('en-US', { persist: false });
    });

    expect(translateKeyStrict('common:nav.dashboard', 'en-US')).toBe('Dashboard');
    expect(translateKeyStrict('common:nav.dashboard', 'zh-CN')).toBe('控制台');
    expect(translateKeyStrict('common:does.not.exist', 'en-US')).toBeNull();
  });

  it('persists first-visit detected locale to localStorage and syncs <html lang> on I18nProvider mount', () => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'language', {
      writable: true,
      configurable: true,
      value: 'en-GB',
    });

    render(
      <I18nProvider>
        <div>First Visit</div>
      </I18nProvider>
    );

    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(getActiveLocale()).toBe('en-US');
  });
});
