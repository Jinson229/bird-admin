import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useAuth } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { notifyBoundUnauthorized } from '@/common/http/authBridge';
import { ApiAuthError } from '@/common/http/errors';
import { i18n } from '@/common/i18n';
import { SseNotificationManager } from './notificationManager';
import { SseNotificationViewport } from './SseNotificationViewport';
import {
  SseTabCoordinator,
  type SseBroadcastChannelLike,
  type SseManagedClient,
} from './tabCoordinator';
import type { SseClientOptions } from './client';
import {
  isSafeInternalSsePath,
  type SseConnectionStatus,
  type SseNotificationPayload,
  type SseSessionRevokedPayload,
} from './types';

export type SseTopicHandler = (payload: SseNotificationPayload) => void;
export type SseNavigatorFn = (to: string) => void;

export interface SseNotificationContextValue {
  readonly connectionStatus: SseConnectionStatus;
  readonly subscribeTopic: (topic: string, handler: SseTopicHandler) => () => void;
  readonly registerNavigator: (navigator: SseNavigatorFn) => () => void;
  readonly dismissNotification: (id: string) => void;
  readonly clearAllNotifications: () => void;
}

const SseNotificationContext = createContext<SseNotificationContextValue | null>(null);

export interface SseNotificationProviderProps {
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly baseUrl?: string;
  readonly createChannel?: (name: string) => SseBroadcastChannelLike | null;
  readonly createClient?: (clientOptions: SseClientOptions) => SseManagedClient;
  readonly onViewportHeightChange?: (height: number) => void;
  readonly manager?: SseNotificationManager;
}

function resolveSessionRevokedMessage(reason: string): string {
  switch (reason) {
    case 'kicked':
      return i18n.t('common:sse.revokedReasons.kicked');
    case 'account_disabled':
      return i18n.t('common:sse.revokedReasons.account_disabled');
    case 'account_deleted':
      return i18n.t('common:sse.revokedReasons.account_deleted');
    case 'password_reset':
    case 'password_changed':
      return i18n.t('common:sse.revokedReasons.password_changed');
    case 'logout':
      return i18n.t('common:sse.revokedReasons.logout');
    default:
      return i18n.t('common:sse.revokedReasons.default');
  }
}

/**
 * 全局 SSE 实时通知上下文与生命周期编排器（挂载于 AuthProvider 之内）：
 * - 仅在 authenticated 且持有有效 token/user 时启动同源同账号同 Token 的多标签页协调连接；
 * - 收到 session_revoked 或 401 时立即中断连接、清空在屏通知卡片并联动 AuthProvider 退出至 /login；
 * - 登出或切换账号（sessionEpoch/token 变化）时立即终止旧连接并彻底销毁旧会话残留卡片；
 * - 通过显式 Context 暴露 useSseTopic(topic, handler) 供业务页面按需监听主题，零全局隐式事件总线。
 */
export function SseNotificationProvider({
  children,
  disabled = false,
  fetchImpl,
  baseUrl,
  createChannel,
  createClient,
  onViewportHeightChange,
  manager: providedManager,
}: SseNotificationProviderProps) {
  const { status, token, user, sessionEpoch, clearSession, getSessionEpoch } = useAuth();
  const [internalManager] = useState(() => new SseNotificationManager());
  const manager = providedManager ?? internalManager;

  const [connectionStatus, setConnectionStatus] = useState<SseConnectionStatus>('idle');

  const topicListenersRef = useRef<Map<string, Set<SseTopicHandler>>>(new Map());
  const navigatorRef = useRef<SseNavigatorFn | null>(null);
  const clearSessionRef = useRef(clearSession);
  const getSessionEpochRef = useRef(getSessionEpoch);

  useEffect(() => {
    clearSessionRef.current = clearSession;
  }, [clearSession]);

  useEffect(() => {
    getSessionEpochRef.current = getSessionEpoch;
  }, [getSessionEpoch]);

  useEffect(() => {
    return () => {
      if (!providedManager) {
        internalManager.dispose();
      }
    };
  }, [providedManager, internalManager]);

  const subscribeTopic = useCallback((topic: string, handler: SseTopicHandler): (() => void) => {
    const normalized = topic.trim();
    if (normalized === '') {
      return () => undefined;
    }
    let set = topicListenersRef.current.get(normalized);
    if (!set) {
      set = new Set();
      topicListenersRef.current.set(normalized, set);
    }
    set.add(handler);
    return () => {
      const current = topicListenersRef.current.get(normalized);
      if (!current) {
        return;
      }
      current.delete(handler);
      if (current.size === 0) {
        topicListenersRef.current.delete(normalized);
      }
    };
  }, []);

  const registerNavigator = useCallback((navigator: SseNavigatorFn): (() => void) => {
    navigatorRef.current = navigator;
    return () => {
      if (navigatorRef.current === navigator) {
        navigatorRef.current = null;
      }
    };
  }, []);

  const handleNavigate = useCallback((to: string) => {
    if (!isSafeInternalSsePath(to)) {
      return;
    }
    if (navigatorRef.current !== null) {
      navigatorRef.current(to);
      return;
    }
    if (typeof window !== 'undefined' && typeof window.history.pushState === 'function') {
      window.history.pushState(null, '', to);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }, []);

  // 会话切换、退出登录或未认证时立即清空旧会话残留的全部在屏通知（含未关闭预警与警报）
  useEffect(() => {
    manager.clearAll();
    onViewportHeightChange?.(0);
  }, [sessionEpoch, token, manager, onViewportHeightChange]);

  // 认证态启停 SSE 连接与同 Token 多标签页协调器
  const isConnectionEligible = !disabled && status === 'authenticated' && Boolean(token && user);

  useEffect(() => {
    if (!isConnectionEligible || !token || !user) {
      return;
    }

    const activeEpoch = sessionEpoch;
    const activeToken = token;
    let disposed = false;

    const isStaleSession = () => disposed || getSessionEpochRef.current() !== activeEpoch;

    const handleNotification = (payload: SseNotificationPayload) => {
      if (isStaleSession()) {
        return;
      }
      manager.upsert(payload);
      if (payload.topic) {
        const listeners = topicListenersRef.current.get(payload.topic);
        if (listeners) {
          for (const listener of listeners) {
            listener(payload);
          }
        }
      }
    };

    const handleSessionRevoked = (payload: SseSessionRevokedPayload) => {
      if (isStaleSession()) {
        return;
      }
      manager.clearAll();
      clearSessionRef.current();
      notify.warning(resolveSessionRevokedMessage(payload.reason), {
        id: 'auth-session-expired',
      });
    };

    const handleUnauthorized = (requestId: string | null) => {
      if (isStaleSession()) {
        return;
      }
      manager.clearAll();
      notifyBoundUnauthorized(
        new ApiAuthError('SSE authentication failed', 40100, requestId),
        activeToken
      );
    };

    const coordinator = new SseTabCoordinator({
      userId: user.id,
      token: activeToken,
      fetchImpl,
      baseUrl,
      createChannel,
      createClient,
      onStatusChange: (nextStatus) => {
        if (!isStaleSession()) {
          setConnectionStatus(nextStatus);
        }
      },
      onNotification: handleNotification,
      onSessionRevoked: handleSessionRevoked,
      onUnauthorized: handleUnauthorized,
      onMalformedFrame: (rawData) => {
        console.warn('[SSE] Dropped malformed notification payload', { length: rawData.length });
      },
    });

    coordinator.start();

    return () => {
      disposed = true;
      coordinator.stop();
      setConnectionStatus('idle');
    };
  }, [
    isConnectionEligible,
    token,
    user,
    sessionEpoch,
    fetchImpl,
    baseUrl,
    createChannel,
    createClient,
    manager,
  ]);

  const dismissNotification = useCallback(
    (id: string) => {
      manager.dismiss(id);
    },
    [manager]
  );

  const clearAllNotifications = useCallback(() => {
    manager.clearAll();
  }, [manager]);

  const effectiveConnectionStatus: SseConnectionStatus = isConnectionEligible
    ? connectionStatus
    : 'idle';

  const value = useMemo<SseNotificationContextValue>(
    () => ({
      connectionStatus: effectiveConnectionStatus,
      subscribeTopic,
      registerNavigator,
      dismissNotification,
      clearAllNotifications,
    }),
    [
      effectiveConnectionStatus,
      subscribeTopic,
      registerNavigator,
      dismissNotification,
      clearAllNotifications,
    ]
  );

  return (
    <SseNotificationContext.Provider value={value}>
      {children}
      <SseNotificationViewport
        manager={manager}
        onNavigate={handleNavigate}
        onHeightChange={onViewportHeightChange}
      />
    </SseNotificationContext.Provider>
  );
}

export function useSseNotificationContextOptional(): SseNotificationContextValue | null {
  return useContext(SseNotificationContext);
}

/**
 * 面向业务页面的显式主题订阅 Hook（如 useSseTopic('spi.ad.media', handler)）：
 * 当收到匹配 topic 的 SSE 通知时调用 handler，组件卸载或 topic 变更时自动清理订阅。
 */
export function useSseTopic(topic: string | null | undefined, handler: SseTopicHandler): void {
  const ctx = useContext(SseNotificationContext);
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    if (!ctx || !topic || topic.trim() === '') {
      return;
    }
    return ctx.subscribeTopic(topic, (payload) => {
      handlerRef.current(payload);
    });
  }, [ctx, topic]);
}
