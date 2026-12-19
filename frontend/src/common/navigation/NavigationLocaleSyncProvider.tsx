import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useAuth } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { ApiAuthError } from '@/common/http/errors';
import { i18n, type SupportedLocale } from '@/common/i18n';
import { useLocale } from '@/common/i18n/I18nProvider';

export interface NavigationLocaleSyncContextValue {
  /** 显式触发一次当前语言导航校正（推进校正代次并建立新一轮）。 */
  readonly retryNavigationLocaleSync: () => Promise<void>;
}

const NavigationLocaleSyncContext = createContext<NavigationLocaleSyncContextValue | null>(null);

function buildRoundKey(sessionEpoch: number, token: string, targetLocale: SupportedLocale): string {
  return `${String(sessionEpoch)}|${token}|${targetLocale}`;
}

/**
 * 导航语言校正协调器（挂载于 AppProviders -> AuthProvider 内部，跨路由与壳层重挂载保持稳定）：
 * - 在首次已认证挂载、登录/启动恢复完成、账号/会话变化与语言变化时比较 `menusLocale` 与当前 `locale`；
 * - 若 `menusLocale === null`（兼容旧测试夹具未传语言元数据）或已匹配当前 `locale`，推进代次使在途旧语言校正失效且不发冗余请求；
 * - 为每次校正分配单调递增的 `correctionGen`（在进入匹配态、失活态、语言/会话变化或显式重试时推进），
 *   并将其与 `expectedLocale` 一并透传至 `refreshUser()`，确保：
 *   1. “中 -> 英(在途) -> 中”时在途英文响应或迟到 401 绝不覆写状态或踢出当前会话；
 *   2. “失败/在途旧请求 -> 显式重试成功”后旧请求迟到失败绝不弹出过期告警；
 *   3. 同轮次重渲染/重挂载去重且失败不形成自动重试循环，语言切换或显式重试允许建立新一轮。
 */
export function NavigationLocaleSyncProvider({ children }: { readonly children: ReactNode }) {
  const { locale } = useLocale();
  const { status, isAuthenticated, token, menusLocale, sessionEpoch, getSessionEpoch, refreshUser } =
    useAuth();

  // 当前活跃轮次去重键：同轮次重渲染/重挂载不重复发请求，语言/会话变化自然开启新一轮
  const lastAttemptedRoundRef = useRef<string | null>(null);
  // 单调递增的校正代次：每次进入新轮次、显式重试、回到已匹配语言或登出均递增，用于隔离一切在途旧回调
  const correctionGenRef = useRef<number>(0);
  const latestStateRef = useRef<{
    locale: SupportedLocale;
    token: string | null;
    sessionEpoch: number;
    status: typeof status;
  }>({
    locale,
    token,
    sessionEpoch,
    status,
  });

  useEffect(() => {
    latestStateRef.current = { locale, token, sessionEpoch, status };
  }, [locale, token, sessionEpoch, status]);

  const runCorrection = useCallback(
    async (options: {
      generation: number;
      expectedEpoch: number;
      expectedToken: string;
      targetLocale: SupportedLocale;
    }) => {
      const isCurrentCorrection = (): boolean => {
        const latest = latestStateRef.current;
        return (
          options.generation === correctionGenRef.current &&
          options.expectedEpoch === getSessionEpoch() &&
          options.expectedToken === latest.token &&
          options.targetLocale === latest.locale &&
          latest.status === 'authenticated'
        );
      };

      try {
        await refreshUser({
          expectedLocale: options.targetLocale,
          isCurrentRound: isCurrentCorrection,
        });
      } catch (err: unknown) {
        // 401 已由 AuthProvider 在 isCurrentRound 守卫下处理会话失效，不重复弹导航降级告警
        if (err instanceof ApiAuthError) {
          return;
        }
        // 代次、目标语言、会话世代或 token 已变化时丢弃过期失败回调，绝不在更新的重试成功后弹旧告警
        if (!isCurrentCorrection()) {
          return;
        }
        notify.warning(i18n.t('common:nav.localeSyncFailed'), {
          id: 'nav-locale-sync-failed',
        });
      }
    },
    [refreshUser, getSessionEpoch]
  );

  useEffect(() => {
    if (status !== 'authenticated' || !isAuthenticated || !token) {
      if (lastAttemptedRoundRef.current !== null) {
        lastAttemptedRoundRef.current = null;
        correctionGenRef.current += 1;
      }
      return;
    }

    // menusLocale === null（未提供元数据的兼容夹具）或已匹配当前语言：
    // 若先前存在失配在途轮次（如 中 -> 英(在途) -> 中），必须递增 correctionGen 使旧请求彻底失效
    if (menusLocale === null || menusLocale === locale) {
      if (lastAttemptedRoundRef.current !== null) {
        lastAttemptedRoundRef.current = null;
        correctionGenRef.current += 1;
      }
      return;
    }

    const roundKey = buildRoundKey(sessionEpoch, token, locale);
    if (lastAttemptedRoundRef.current === roundKey) {
      return;
    }

    lastAttemptedRoundRef.current = roundKey;
    const generation = ++correctionGenRef.current;
    void runCorrection({
      generation,
      expectedEpoch: sessionEpoch,
      expectedToken: token,
      targetLocale: locale,
    });
  }, [status, isAuthenticated, token, menusLocale, locale, sessionEpoch, runCorrection]);

  const retryNavigationLocaleSync = useCallback(async () => {
    const latest = latestStateRef.current;
    if (latest.status !== 'authenticated' || !latest.token) {
      return;
    }
    const currentEpoch = getSessionEpoch();
    const roundKey = buildRoundKey(currentEpoch, latest.token, latest.locale);
    lastAttemptedRoundRef.current = roundKey;
    const generation = ++correctionGenRef.current;
    await runCorrection({
      generation,
      expectedEpoch: currentEpoch,
      expectedToken: latest.token,
      targetLocale: latest.locale,
    });
  }, [getSessionEpoch, runCorrection]);

  const value = useMemo<NavigationLocaleSyncContextValue>(
    () => ({ retryNavigationLocaleSync }),
    [retryNavigationLocaleSync]
  );

  return (
    <NavigationLocaleSyncContext.Provider value={value}>
      {children}
    </NavigationLocaleSyncContext.Provider>
  );
}

export function useNavigationLocaleSyncOptional(): NavigationLocaleSyncContextValue | null {
  return useContext(NavigationLocaleSyncContext);
}
