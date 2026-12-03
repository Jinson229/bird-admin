import { useCallback, useEffect, useRef, useState } from 'react';

export interface RaceSafeState<TParams, TResult> {
  data: TResult | null;
  error: Error | null;
  isLoading: boolean;
  execute: (params: TParams) => Promise<TResult | null>;
  cancel: () => void;
}

export function useRaceSafeRequest<TParams, TResult>(
  executor: (params: TParams, signal: AbortSignal) => Promise<TResult>
): RaceSafeState<TParams, TResult> {
  const controllerRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const executorRef = useRef(executor);

  useEffect(() => {
    executorRef.current = executor;
  }, [executor]);

  const [data, setData] = useState<TResult | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const cancel = useCallback(() => {
    seqRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setIsLoading(false);
  }, []);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  const execute = useCallback(async (params: TParams): Promise<TResult | null> => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    const currentSeq = seqRef.current + 1;
    seqRef.current = currentSeq;

    setIsLoading(true);
    setError(null);

    try {
      const result = await executorRef.current(params, controller.signal);
      if (seqRef.current !== currentSeq || controller.signal.aborted) {
        return null;
      }
      setData(result);
      setIsLoading(false);
      return result;
    } catch (err: unknown) {
      if (seqRef.current !== currentSeq || controller.signal.aborted) {
        return null;
      }
      const normalized = err instanceof Error ? err : new Error(String(err));
      setError(normalized);
      setIsLoading(false);
      return null;
    }
  }, []);

  return { data, error, isLoading, execute, cancel };
}
