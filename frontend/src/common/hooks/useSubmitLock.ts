import { useCallback, useRef, useState } from 'react';

export interface SubmitLockState {
  isSubmitting: boolean;
  run: <T>(action: () => Promise<T>) => Promise<T | undefined>;
}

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
