import '@testing-library/jest-dom/vitest';
import { beforeEach } from 'vitest';
import { applyLocaleChange, LOCALE_STORAGE_KEY } from '@/common/i18n';

// 保持测试环境默认语言为简体中文（与既有测试断言兼容），各多语言专项测试可显式覆写
if (typeof navigator !== 'undefined') {
  Object.defineProperty(navigator, 'language', {
    writable: true,
    configurable: true,
    value: 'zh-CN',
  });
}

beforeEach(() => {
  try {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  } catch {
    // 忽略存储异常
  }
  applyLocaleChange('zh-CN', { persist: false });
});

// 补齐 jsdom 缺失的标准浏览器 API，支撑 next-themes、useIsMobile 与 Base UI 浮层交互测试
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverPolyfill implements ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = ResizeObserverPolyfill;
}

if (typeof Element !== 'undefined') {
  if (typeof Element.prototype.scrollIntoView !== 'function') {
    Element.prototype.scrollIntoView = () => {};
  }
  if (typeof Element.prototype.hasPointerCapture !== 'function') {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (typeof Element.prototype.setPointerCapture !== 'function') {
    Element.prototype.setPointerCapture = () => {};
  }
  if (typeof Element.prototype.releasePointerCapture !== 'function') {
    Element.prototype.releasePointerCapture = () => {};
  }
}
