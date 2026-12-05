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
import { bindHttpAuthBridge, type HttpAuthBridgeBinding } from '@/common/http/authBridge';
import { httpClient } from '@/common/http/client';
import { ApiAuthError, ApiError } from '@/common/http/errors';

export const AUTH_TOKEN_STORAGE_KEY = 'bird_admin_token';

/** 后端登录与 /api/v1/auth/me 统一返回的管理员载荷结构（snake_case）。 */
export interface BackendAuthUser {
  id: number | string;
  username: string;
  nickname?: string;
  email?: string | null;
  phone?: string | null;
  dept_id?: number | string | null;
  status?: number;
  is_super_admin: boolean | number;
  permissions: readonly string[];
  last_login_at?: string | null;
}

/** 前端规范化后的当前登录管理员模型（camelCase，id 统一字符串以兼容超安全整数）。 */
export interface AuthUser {
  id: string;
  username: string;
  nickname?: string;
  email?: string | null;
  phone?: string | null;
  deptId?: string | null;
  status?: number;
  permissions: readonly string[];
  isSuperAdmin?: boolean;
  lastLoginAt?: string | null;
}

/** 显式映射后端 snake_case 认证载荷至前端 AuthUser，确保 is_super_admin 精确转为布尔值。 */
export function mapBackendAuthUser(raw: BackendAuthUser): AuthUser {
  return {
    id: String(raw.id),
    username: raw.username,
    nickname: raw.nickname ?? '',
    email: raw.email ?? null,
    phone: raw.phone ?? null,
    deptId: raw.dept_id !== undefined && raw.dept_id !== null ? String(raw.dept_id) : null,
    status: raw.status ?? 1,
    isSuperAdmin: Boolean(raw.is_super_admin),
    permissions: Array.isArray(raw.permissions) ? [...raw.permissions] : [],
    lastLoginAt: raw.last_login_at ?? null,
  };
}

export type AuthStatus = 'hydrating' | 'authenticated' | 'unauthenticated' | 'error';

export interface HydrateErrorInfo {
  message: string;
  requestId: string | null;
}

export interface AuthContextValue {
  status: AuthStatus;
  token: string | null;
  user: AuthUser | null;
  isAuthenticated: boolean;
  hydrateError: HydrateErrorInfo | null;
  hasPermission: (code?: string) => boolean;
  setSession: (token: string, user: AuthUser) => void;
  clearSession: () => void;
  logout: () => Promise<void>;
  retryHydrate: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredToken(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    return raw && raw.trim() !== '' ? raw.trim() : null;
  } catch {
    return null;
  }
}

function writeStoredToken(token: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
  } catch {
    // 忽略受限隐私模式下 localStorage 写入异常
  }
}

function removeStoredToken(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    // 忽略受限隐私模式下 localStorage 删除异常
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

export interface AuthProviderProps {
  children: ReactNode;
  /** 测试显式预设会话；不传时按生产模式自动从 localStorage 恢复。 */
  initialSession?: { token: string; user: AuthUser } | null;
  /** 兼容旧测试的显式预设令牌（与 initialUser 同时传入非空值时跳过自动恢复）。 */
  initialToken?: string | null;
  /** 兼容旧测试的显式预设用户。 */
  initialUser?: AuthUser | null;
  /** 测试环境显式关闭 localStorage 自动恢复。 */
  disableAutoHydrate?: boolean;
  /** 可选注入当前会话拉取器（默认请求 GET /api/v1/auth/me）。 */
  fetchCurrentUser?: (token: string, signal: AbortSignal) => Promise<AuthUser>;
  /** 可选注入服务端登出请求器（默认请求 POST /api/v1/auth/logout）。 */
  performLogout?: (token: string) => Promise<void>;
  /** 会话切换或退出时触发的清理回调（由 AppProviders 注入用于取消并清空 TanStack Query 缓存）。 */
  onSessionChange?: () => void;
}

async function defaultFetchCurrentUser(token: string, signal: AbortSignal): Promise<AuthUser> {
  const raw = await httpClient.get<BackendAuthUser>('/api/v1/auth/me', {
    signal,
    headers: { Authorization: `Bearer ${token}` },
    skipUnauthorizedHandler: true,
  });
  return mapBackendAuthUser(raw);
}

async function defaultPerformLogout(token: string): Promise<void> {
  await httpClient.post('/api/v1/auth/logout', undefined, {
    headers: { Authorization: `Bearer ${token}` },
    skipUnauthorizedHandler: true,
  });
}

interface InitialAuthState {
  status: AuthStatus;
  token: string | null;
  user: AuthUser | null;
  shouldHydrate: boolean;
}

function resolveInitialState(props: AuthProviderProps): InitialAuthState {
  if (props.initialSession) {
    return {
      status: 'authenticated',
      token: props.initialSession.token,
      user: props.initialSession.user,
      shouldHydrate: false,
    };
  }

  if (props.initialToken && props.initialUser) {
    return {
      status: 'authenticated',
      token: props.initialToken,
      user: props.initialUser,
      shouldHydrate: false,
    };
  }

  if (props.disableAutoHydrate) {
    return {
      status: 'unauthenticated',
      token: null,
      user: null,
      shouldHydrate: false,
    };
  }

  const stored = readStoredToken();
  if (stored) {
    return {
      status: 'hydrating',
      token: stored,
      user: null,
      shouldHydrate: true,
    };
  }

  return {
    status: 'unauthenticated',
    token: null,
    user: null,
    shouldHydrate: false,
  };
}

/**
 * 前端认证上下文提供者：维护 hydrating/authenticated/unauthenticated/error 四态状态机、
 * localStorage 持久化、网络/5xx 保留凭证重试与基于 sessionEpoch 的迟到旧响应竞态隔离。
 */
export function AuthProvider(props: AuthProviderProps) {
  const {
    children,
    fetchCurrentUser = defaultFetchCurrentUser,
    performLogout = defaultPerformLogout,
    onSessionChange,
  } = props;

  const [initial] = useState<InitialAuthState>(() => resolveInitialState(props));
  const [status, setStatus] = useState<AuthStatus>(initial.status);
  const [token, setToken] = useState<string | null>(initial.token);
  const [user, setUser] = useState<AuthUser | null>(initial.user);
  const [hydrateError, setHydrateError] = useState<HydrateErrorInfo | null>(null);
  const [hydrateAttempt, setHydrateAttempt] = useState<number>(() => (initial.shouldHydrate ? 1 : 0));

  const tokenRef = useRef<string | null>(initial.token);
  const sessionEpochRef = useRef<number>(0);
  const hydrateControllerRef = useRef<AbortController | null>(null);
  const fetchCurrentUserRef = useRef(fetchCurrentUser);
  const performLogoutRef = useRef(performLogout);
  const onSessionChangeRef = useRef(onSessionChange);

  useEffect(() => {
    fetchCurrentUserRef.current = fetchCurrentUser;
  }, [fetchCurrentUser]);

  useEffect(() => {
    performLogoutRef.current = performLogout;
  }, [performLogout]);

  useEffect(() => {
    onSessionChangeRef.current = onSessionChange;
  }, [onSessionChange]);

  const abortHydration = useCallback(() => {
    hydrateControllerRef.current?.abort();
    hydrateControllerRef.current = null;
  }, []);

  const clearSession = useCallback(() => {
    sessionEpochRef.current += 1;
    abortHydration();
    removeStoredToken();
    tokenRef.current = null;
    setToken(null);
    setUser(null);
    setHydrateError(null);
    setStatus('unauthenticated');
    onSessionChangeRef.current?.();
  }, [abortHydration]);

  const setSession = useCallback(
    (nextToken: string, nextUser: AuthUser) => {
      const prevToken = tokenRef.current;
      sessionEpochRef.current += 1;
      abortHydration();
      writeStoredToken(nextToken);
      tokenRef.current = nextToken;
      setToken(nextToken);
      setUser(nextUser);
      setHydrateError(null);
      setStatus('authenticated');
      // 切换账号或覆盖旧会话时清理旧查询缓存，防跨账号数据残留
      if (prevToken !== nextToken) {
        onSessionChangeRef.current?.();
      }
    },
    [abortHydration]
  );

  const retryHydrate = useCallback(() => {
    const activeToken = tokenRef.current ?? readStoredToken();
    if (!activeToken) {
      clearSession();
      return;
    }
    tokenRef.current = activeToken;
    setToken(activeToken);
    setStatus('hydrating');
    setHydrateError(null);
    setHydrateAttempt((prev) => prev + 1);
  }, [clearSession]);

  const logout = useCallback(async () => {
    const tokenToRevoke = tokenRef.current;
    // 立即递增世代并断开本地令牌引用，防止退出期间迟到的旧请求 401 重复触发副作用
    sessionEpochRef.current += 1;
    abortHydration();
    removeStoredToken();
    tokenRef.current = null;
    setToken(null);
    setUser(null);
    setHydrateError(null);
    setStatus('unauthenticated');
    onSessionChangeRef.current?.();

    if (tokenToRevoke) {
      try {
        await performLogoutRef.current(tokenToRevoke);
      } catch {
        // 即使服务端令牌已过期，退出流程仍已彻底清理本地认证态
      }
    }
  }, [abortHydration]);

  useEffect(() => {
    if (hydrateAttempt === 0) {
      return;
    }
    const targetToken = tokenRef.current;
    if (!targetToken) {
      return;
    }

    abortHydration();
    const controller = new AbortController();
    hydrateControllerRef.current = controller;
    const epoch = sessionEpochRef.current;

    void fetchCurrentUserRef
      .current(targetToken, controller.signal)
      .then((fetchedUser) => {
        if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
          return;
        }
        tokenRef.current = targetToken;
        setToken(targetToken);
        setUser(fetchedUser);
        setHydrateError(null);
        setStatus('authenticated');
      })
      .catch((err: unknown) => {
        if (epoch !== sessionEpochRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }

        if (err instanceof ApiAuthError) {
          removeStoredToken();
          tokenRef.current = null;
          setToken(null);
          setUser(null);
          setHydrateError(null);
          setStatus('unauthenticated');
          onSessionChangeRef.current?.();
          return;
        }

        // 网络中断或 5xx 故障：保留本地令牌并进入可重试错误态，避免误踢用户下线
        const message =
          err instanceof Error && err.message !== '' ? err.message : '恢复登录状态失败，请稍后重试。';
        const requestId = err instanceof ApiError ? err.requestId : null;
        setHydrateError({ message, requestId });
        setStatus('error');
      });

    return () => {
      controller.abort();
    };
  }, [hydrateAttempt, abortHydration]);

  const clearSessionRef = useRef(clearSession);
  useEffect(() => {
    clearSessionRef.current = clearSession;
  }, [clearSession]);

  useEffect(() => {
    const binding: HttpAuthBridgeBinding = {
      getToken: () => tokenRef.current,
      onUnauthorized: (_error, requestToken) => {
        // 仅当触发 401 的请求令牌仍与当前活跃会话令牌一致时才清理，屏蔽旧会话迟到 401
        if (requestToken === null || tokenRef.current === null || requestToken !== tokenRef.current) {
          return;
        }
        clearSessionRef.current();
      },
    };
    return bindHttpAuthBridge(binding);
  }, []);

  const hasPermission = useCallback(
    (code?: string): boolean => {
      if (!code) {
        return true;
      }
      if (!user) {
        return false;
      }
      if (user.isSuperAdmin) {
        return true;
      }
      return user.permissions.includes(code);
    },
    [user]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      token,
      user,
      isAuthenticated: status === 'authenticated' && Boolean(token && user),
      hydrateError,
      hasPermission,
      setSession,
      clearSession,
      logout,
      retryHydrate,
    }),
    [status, token, user, hydrateError, hasPermission, setSession, clearSession, logout, retryHydrate]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider.');
  }
  return ctx;
}
