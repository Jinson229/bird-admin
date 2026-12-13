import {
  hashKey,
  isCancelledError,
  type QueryKey,
  type QueryObserverResult,
  type RefetchOptions,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { useAuthOptional } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { ApiAuthError } from '@/common/http/errors';

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export interface ManualRefetchNotifyOptions {
  readonly queryKey: QueryKey;
  readonly id: string;
  readonly successMessage: string;
  readonly errorMessage: string;
}

/**
 * 列表与监控页手动刷新 Hook：
 * - 订阅 QueryCache 确认本次刷新对应的 queryKey 真实触发了非手动 `success` 写入，避免 TanStack Query
 *   在已有旧缓存时因 `cancelQueries`（revert: true）直接 resolve 旧数据而误弹成功提示；
 * - 请求被取消（CancelledError / AbortError）、页面已卸载、当前查询条件（queryKey）已切换、
 *   会话世代已变更或被更新的刷新取代时，一律静默丢弃回调；
 * - 遇到 401 时交由 AuthProvider 统一提示过期，不重复弹出刷新失败提示。
 */
export function useManualRefetch<TData, TError>(
  refetch: (options?: RefetchOptions) => Promise<QueryObserverResult<TData, TError>>,
  options: ManualRefetchNotifyOptions
): () => Promise<void> {
  const queryClient = useQueryClient();
  const auth = useAuthOptional();
  const sessionEpoch = auth?.sessionEpoch ?? 0;
  const queryHash = hashKey(options.queryKey);

  const mountedRef = useRef(true);
  const sessionEpochRef = useRef(sessionEpoch);
  const queryHashRef = useRef(queryHash);
  const requestSeqRef = useRef(0);
  const refetchRef = useRef(refetch);
  const optionsRef = useRef(options);
  const activeUnsubscribesRef = useRef<Set<() => void>>(new Set());

  useEffect(() => {
    sessionEpochRef.current = sessionEpoch;
  }, [sessionEpoch]);

  useEffect(() => {
    queryHashRef.current = queryHash;
  }, [queryHash]);

  useEffect(() => {
    refetchRef.current = refetch;
  }, [refetch]);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  useEffect(() => {
    mountedRef.current = true;
    const unsubscribes = activeUnsubscribesRef.current;
    return () => {
      mountedRef.current = false;
      unsubscribes.forEach((unsubscribe) => {
        unsubscribe();
      });
      unsubscribes.clear();
    };
  }, []);

  return useCallback(async () => {
    const startEpoch = sessionEpochRef.current;
    const targetQueryHash = queryHashRef.current;
    const seq = ++requestSeqRef.current;
    const { id, successMessage, errorMessage } = optionsRef.current;

    const isStale = () =>
      !mountedRef.current ||
      sessionEpochRef.current !== startEpoch ||
      queryHashRef.current !== targetQueryHash ||
      requestSeqRef.current !== seq;

    let completedFreshFetch = false;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.query.queryHash === targetQueryHash &&
        event.action.type === 'success' &&
        !event.action.manual
      ) {
        completedFreshFetch = true;
      }
    });
    activeUnsubscribesRef.current.add(unsubscribe);

    try {
      const result = await refetchRef.current({ throwOnError: true });
      if (isStale() || !completedFreshFetch || !result.isSuccess) {
        return;
      }
      notify.success(successMessage, { id });
    } catch (error: unknown) {
      if (isStale()) {
        return;
      }
      if (isCancelledError(error) || isAbortError(error) || error instanceof ApiAuthError) {
        return;
      }
      notify.error(errorMessage, { id });
    } finally {
      unsubscribe();
      activeUnsubscribesRef.current.delete(unsubscribe);
    }
  }, [queryClient]);
}
