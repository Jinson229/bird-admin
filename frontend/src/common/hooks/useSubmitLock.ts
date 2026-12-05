import { useCallback, useRef, useState } from 'react';

export interface SubmitLockState {
  isSubmitting: boolean;
  run: <T>(action: () => Promise<T>) => Promise<T | undefined>;
}

/**
 * 防重复提交锁 Hook：使用同步 ref 锁立即拦截连点（避免 React 状态异步更新间隙发出重复写请求）。
 */
export function useSubmitLock(): SubmitLockState {
  const lockRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (lockRef.current) {
      return undefined;
    }

    lockRef.current = true;
    setIsSubmitting(true);

    try {
      return await action();
    } finally {
      lockRef.current = false;
      setIsSubmitting(false);
    }
  }, []);

  return { isSubmitting, run };
}
