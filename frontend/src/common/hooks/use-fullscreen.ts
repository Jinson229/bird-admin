import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

interface FullscreenDocument extends Document {
  readonly webkitFullscreenElement?: Element | null;
  readonly webkitFullscreenEnabled?: boolean;
  readonly webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  readonly webkitRequestFullscreen?: () => Promise<void> | void;
}

const FULLSCREEN_TRANSITION_TIMEOUT_MS = 1500;

function getFullscreenSnapshot(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  const doc = document as FullscreenDocument;
  return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
}

function getServerSnapshot(): boolean {
  return false;
}

function subscribeFullscreen(callback: () => void): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  document.addEventListener('fullscreenchange', callback);
  document.addEventListener('webkitfullscreenchange', callback);
  return () => {
    document.removeEventListener('fullscreenchange', callback);
    document.removeEventListener('webkitfullscreenchange', callback);
  };
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  const doc = document as FullscreenDocument;
  const root = doc.documentElement as FullscreenElement | null;
  if (!root) {
    return false;
  }
  const standardSupported =
    doc.fullscreenEnabled !== false && typeof root.requestFullscreen === 'function';
  const webkitSupported =
    doc.webkitFullscreenEnabled !== false && typeof root.webkitRequestFullscreen === 'function';
  return standardSupported || webkitSupported;
}

export type FullscreenToggleResult = 'entered' | 'exited' | 'unsupported' | 'failed';

export interface UseFullscreenOptions {
  /** 等待无 Promise 返回值（如旧版 WebKit）触发 change/error 事件的超时上限（毫秒）。 */
  readonly transitionTimeoutMs?: number;
}

/**
 * 跨浏览器文档级全屏切换 Hook：
 * - 基于 document.documentElement 请求全屏，确保挂载在 body 的 Dialog / Popover / Select / Toaster 浮层完整可见；
 * - 通过 useSyncExternalStore 监听 fullscreenchange / webkitfullscreenchange，按 Esc 退出也能实时同步图标状态；
 * - 对返回 void 的 WebKit 全屏 API 与标准 Promise API 均结合 fullscreenchange/fullscreenerror 事件判定最终成败，避免遗漏异步失败。
 */
export function useFullscreen(options: UseFullscreenOptions = {}) {
  const transitionTimeoutMs = options.transitionTimeoutMs ?? FULLSCREEN_TRANSITION_TIMEOUT_MS;
  const isFullscreen = useSyncExternalStore(
    subscribeFullscreen,
    getFullscreenSnapshot,
    getServerSnapshot
  );
  const togglingRef = useRef(false);
  const cancelPendingRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      cancelPendingRef.current?.();
      cancelPendingRef.current = null;
      togglingRef.current = false;
    },
    []
  );

  const toggleFullscreen = useCallback(async (): Promise<FullscreenToggleResult> => {
    if (togglingRef.current || typeof document === 'undefined') {
      return getFullscreenSnapshot() ? 'entered' : 'exited';
    }

    const doc = document as FullscreenDocument;
    const root = doc.documentElement as FullscreenElement | null;
    const currentlyFullscreen = getFullscreenSnapshot();
    const targetState = !currentlyFullscreen;
    const successResult: FullscreenToggleResult = targetState ? 'entered' : 'exited';

    let invoke: (() => Promise<void> | void) | null = null;
    if (currentlyFullscreen) {
      if (typeof doc.exitFullscreen === 'function') {
        invoke = () => doc.exitFullscreen();
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        invoke = () => doc.webkitExitFullscreen?.();
      }
    } else if (isFullscreenSupported() && root) {
      if (doc.fullscreenEnabled !== false && typeof root.requestFullscreen === 'function') {
        invoke = () => root.requestFullscreen();
      } else if (
        doc.webkitFullscreenEnabled !== false &&
        typeof root.webkitRequestFullscreen === 'function'
      ) {
        invoke = () => root.webkitRequestFullscreen?.();
      }
    }

    if (!invoke) {
      return 'unsupported';
    }

    togglingRef.current = true;
    let settledResult: FullscreenToggleResult | null = null;
    let resolveEvent!: (result: FullscreenToggleResult) => void;
    const eventPromise = new Promise<FullscreenToggleResult>((resolve) => {
      resolveEvent = resolve;
    });

    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
      document.removeEventListener('fullscreenerror', onError);
      document.removeEventListener('webkitfullscreenerror', onError);
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (cancelPendingRef.current === cancel) {
        cancelPendingRef.current = null;
      }
    };

    const settle = (result: FullscreenToggleResult) => {
      if (settledResult !== null) {
        return;
      }
      settledResult = result;
      cleanup();
      resolveEvent(result);
    };

    const onChange = () => {
      if (getFullscreenSnapshot() === targetState) {
        settle(successResult);
      }
    };

    const onError = () => {
      settle('failed');
    };

    const cancel = () => {
      settle(getFullscreenSnapshot() === targetState ? successResult : 'failed');
    };

    cancelPendingRef.current = cancel;
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    document.addEventListener('fullscreenerror', onError);
    document.addEventListener('webkitfullscreenerror', onError);
    timeoutId = setTimeout(() => {
      settle(getFullscreenSnapshot() === targetState ? successResult : 'failed');
    }, transitionTimeoutMs);

    try {
      const maybePromise = invoke();
      if (isPromiseLike(maybePromise)) {
        await maybePromise;
        if (settledResult !== null) {
          return settledResult;
        }
        if (getFullscreenSnapshot() === targetState) {
          settle(successResult);
          return successResult;
        }
        return await eventPromise;
      }

      if (settledResult !== null) {
        return settledResult;
      }
      return await eventPromise;
    } catch {
      settle('failed');
      return 'failed';
    } finally {
      cleanup();
      togglingRef.current = false;
    }
  }, [transitionTimeoutMs]);

  return {
    isFullscreen,
    toggleFullscreen,
  };
}
