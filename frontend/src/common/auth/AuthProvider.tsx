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
import { notify } from '@/common/feedback/notify';
import { bindHttpAuthBridge, type HttpAuthBridgeBinding } from '@/common/http/authBridge';
import { httpClient } from '@/common/http/client';
import { ApiAuthError, ApiError } from '@/common/http/errors';
import { i18n } from '@/common/i18n';
import { getActiveLocale } from '@/common/i18n/localeBridge';
import { normalizeSupportedLocale, type SupportedLocale } from '@/common/i18n/types';

export const AUTH_TOKEN_STORAGE_KEY = 'bird_admin_token';

/** 后端登录与 /api/v1/auth/me 下发的动态导航菜单树节点（snake_case）。 */
export interface BackendAuthMenuNode {
  id: number | string;
  code: string;
  type: number;
  title: string;
  is_custom_title?: boolean | number;
  icon?: string | null;
  route_path?: string | null;
  permission_code?: string | null;
  sort?: number;
  children?: readonly BackendAuthMenuNode[];
}

/** 前端强类型递归导航菜单节点（camelCase）。 */
export interface AuthMenuNode {
  id: string;
  code: string;
  type: 1 | 2;
  title: string;
  /** 后端标记该节点标题是否为运维手工改名或自定义菜单；缺失时默认 false（兼容旧测试夹具）。 */
  isCustomTitle?: boolean;
  icon: string | null;
  routePath: string | null;
  permissionCode: string | null;
  sort: number;
  children: readonly AuthMenuNode[];
}

/** 携带显式载荷语言元数据的认证用户结果（登录、启动恢复、刷新共用）。 */
export interface AuthUserWithLocale {
  readonly user: AuthUser;
  readonly menusLocale: SupportedLocale | null;
}

export type FetchCurrentUserResult = AuthUser | AuthUserWithLocale;

function isAuthUserWithLocale(value: FetchCurrentUserResult): value is AuthUserWithLocale {
  return (
    typeof value === 'object' &&
    value !== null &&
    'user' in value &&
    'menusLocale' in value &&
    typeof (value as AuthUserWithLocale).user === 'object' &&
    (value as AuthUserWithLocale).user !== null
  );
}

/** 统一解析单次认证响应的动态菜单语言：优先响应头 Content-Language，缺失/非法时回退本次请求语言快照。 */
export function resolveMenusLocaleFromMeta(
  contentLanguage: SupportedLocale | null,
  requestLocale: SupportedLocale
): SupportedLocale {
  return contentLanguage ?? requestLocale;
}

/** 后端认证载荷中的 5 档数据权限汇总结构（snake_case）。 */
export interface BackendAuthDataScope {
  all?: boolean;
  self_only?: boolean;
  dept_ids?: readonly (number | string)[];
}

/** 前端规范化后的 5 档数据权限范围模型（deptIds 统一十进制字符串数组以保真 64 位 ID）。 */
export interface AuthDataScope {
  all: boolean;
  selfOnly: boolean;
  deptIds: readonly string[];
}

/** 后端登录与 /api/v1/auth/me 统一返回的管理员载荷结构（snake_case）。 */
export interface BackendAuthUser {
  id: number | string;
  username: string;
  nickname?: string;
  email?: string | null;
  phone?: string | null;
  dept_id?: number | string | null;
  dept_name?: string | null;
  status?: number;
  is_super_admin: boolean | number;
  permissions: readonly string[];
  data_scope?: BackendAuthDataScope;
  menus?: readonly BackendAuthMenuNode[];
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
  deptName?: string | null;
  status?: number;
  permissions: readonly string[];
  dataScope?: AuthDataScope;
  /**
   * 后端下发的可见多级导航菜单树：
   * - `AuthMenuNode[]`（含空数组 `[]`）表示后端明确下发了动态菜单（空数组代表无可见动态菜单，不回退静态菜单）；
   * - `undefined` 表示未提供该字段（仅向后兼容未构造 menus 的旧静态壳层测试）。
   */
  menus?: readonly AuthMenuNode[];
  isSuperAdmin?: boolean;
  lastLoginAt?: string | null;
}

/** 递归映射后端导航菜单节点，过滤非法类型并保持 children 为只读数组。 */
export function mapBackendAuthMenus(
  rawMenus: readonly BackendAuthMenuNode[]
): readonly AuthMenuNode[] {
  const mapped: AuthMenuNode[] = [];
  for (const node of rawMenus) {
    if (node.type !== 1 && node.type !== 2) {
      continue;
    }
    mapped.push({
      id: String(node.id),
      code: node.code,
      type: node.type,
      title: node.title,
      isCustomTitle: Boolean(node.is_custom_title),
      icon: node.icon ?? null,
      routePath: node.route_path ?? null,
      permissionCode: node.permission_code ?? null,
      sort: typeof node.sort === 'number' ? node.sort : 0,
      children: Array.isArray(node.children) ? mapBackendAuthMenus(node.children) : [],
    });
  }
  return mapped;
}

/** 显式映射后端 snake_case 认证载荷至前端 AuthUser，精确区分 menus: [] 与 menus: undefined。 */
export function mapBackendAuthUser(raw: BackendAuthUser): AuthUser {
  const base: AuthUser = {
    id: String(raw.id),
    username: raw.username,
    nickname: raw.nickname ?? '',
    email: raw.email ?? null,
    phone: raw.phone ?? null,
    deptId: raw.dept_id !== undefined && raw.dept_id !== null ? String(raw.dept_id) : null,
    deptName: raw.dept_name ?? null,
    status: raw.status ?? 1,
    isSuperAdmin: Boolean(raw.is_super_admin),
    permissions: Array.isArray(raw.permissions) ? [...raw.permissions] : [],
    lastLoginAt: raw.last_login_at ?? null,
  };

  if (Array.isArray(raw.menus)) {
    base.menus = mapBackendAuthMenus(raw.menus);
  }

  if (raw.data_scope && typeof raw.data_scope === 'object') {
    const deptIds = Array.isArray(raw.data_scope.dept_ids)
      ? raw.data_scope.dept_ids.map((id) => String(id))
      : [];
    base.dataScope = {
      all: Boolean(raw.data_scope.all) || Boolean(raw.is_super_admin),
      selfOnly: Boolean(raw.data_scope.self_only),
      deptIds,
    };
  }

  return base;
}

export type AuthStatus = 'hydrating' | 'authenticated' | 'unauthenticated' | 'error';

export interface HydrateErrorInfo {
  message: string;
  requestId: string | null;
}

/** refreshUser 可选守卫参数：用于按目标语言与协调轮次阻断在途过期刷新回写或触发 401。 */
export interface RefreshUserOptions {
  /** 期望的目标语言；若响应返回时当前活动语言已不再是该值，则丢弃过期的状态回写与 401 处理。 */
  readonly expectedLocale?: SupportedLocale;
  /** 可选自定义轮次有效性断言（如协调器代次校验）；返回 false 时丢弃过期响应与 401 处理。 */
  readonly isCurrentRound?: () => boolean;
}

export interface AuthContextValue {
  status: AuthStatus;
  token: string | null;
  user: AuthUser | null;
  /** 当前权威 user.menus 载荷所属语言（null 表示兼容夹具未提供语言元数据，默认视为匹配）。 */
  menusLocale: SupportedLocale | null;
  isAuthenticated: boolean;
  /** 认证会话世代（每次退出、401 清理或切换账号递增），用于标签与页面状态严格隔离旧会话写回。 */
  sessionEpoch: number;
  /** 同步读取当前权威会话世代，供跨 await 异步写回调在执行副作用前实时校验会话是否已失效。 */
  getSessionEpoch: () => number;
  hydrateError: HydrateErrorInfo | null;
  hasPermission: (code?: string) => boolean;
  setSession: (token: string, user: AuthUser, menusLocale?: SupportedLocale | null) => void;
  clearSession: () => void;
  logout: () => Promise<void>;
  retryHydrate: () => void;
  /** 重新拉取当前会话信息（含最新导航菜单树、部门名称与载荷语言），具备会话世代、序号及可选语言/轮次守卫保护。 */
  refreshUser: (options?: RefreshUserOptions) => Promise<AuthUser>;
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
  initialSession?: { token: string; user: AuthUser; menusLocale?: SupportedLocale | null } | null;
  /** 兼容旧测试的显式预设令牌（与 initialUser 同时传入非空值时跳过自动恢复）。 */
  initialToken?: string | null;
  /** 兼容旧测试的显式预设用户。 */
  initialUser?: AuthUser | null;
  /** 可选显式预设动态菜单所属语言（不传时为 null，兼容旧测试夹具）。 */
  initialMenusLocale?: SupportedLocale | null;
  /** 测试环境显式关闭 localStorage 自动恢复。 */
  disableAutoHydrate?: boolean;
  /** 可选注入当前会话拉取器（默认请求 GET /api/v1/auth/me 并透传 Content-Language / 请求语言快照）。 */
  fetchCurrentUser?: (token: string, signal: AbortSignal) => Promise<FetchCurrentUserResult>;
  /** 可选注入服务端登出请求器（默认请求 POST /api/v1/auth/logout）。 */
  performLogout?: (token: string) => Promise<void>;
  /** 会话切换或退出时触发的清理回调（由 AppProviders 注入用于取消并清空 TanStack Query 缓存）。 */
  onSessionChange?: () => void;
}

async function defaultFetchCurrentUser(
  token: string,
  signal: AbortSignal
): Promise<AuthUserWithLocale> {
  const { data: raw, contentLanguage, requestLocale } =
    await httpClient.requestWithMeta<BackendAuthUser>('/api/v1/auth/me', {
      method: 'GET',
      signal,
      headers: { Authorization: `Bearer ${token}` },
      skipUnauthorizedHandler: true,
    });
  return {
    user: mapBackendAuthUser(raw),
    menusLocale: resolveMenusLocaleFromMeta(contentLanguage, requestLocale),
  };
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
  menusLocale: SupportedLocale | null;
  shouldHydrate: boolean;
}

function resolveInitialState(props: AuthProviderProps): InitialAuthState {
  if (props.initialSession) {
    return {
      status: 'authenticated',
      token: props.initialSession.token,
      user: props.initialSession.user,
      menusLocale:
        normalizeSupportedLocale(props.initialSession.menusLocale ?? props.initialMenusLocale) ??
        null,
      shouldHydrate: false,
    };
  }

  if (props.initialToken && props.initialUser) {
    return {
      status: 'authenticated',
      token: props.initialToken,
      user: props.initialUser,
      menusLocale: normalizeSupportedLocale(props.initialMenusLocale) ?? null,
      shouldHydrate: false,
    };
  }

  if (props.disableAutoHydrate) {
    return {
      status: 'unauthenticated',
      token: null,
      user: null,
      menusLocale: null,
      shouldHydrate: false,
    };
  }

  const stored = readStoredToken();
  if (stored) {
    return {
      status: 'hydrating',
      token: stored,
      user: null,
      menusLocale: null,
      shouldHydrate: true,
    };
  }

  return {
    status: 'unauthenticated',
    token: null,
    user: null,
    menusLocale: null,
    shouldHydrate: false,
  };
}

/**
 * 前端认证上下文提供者：维护 hydrating/authenticated/unauthenticated/error 四态状态机、
 * localStorage 持久化、网络/5xx 保留凭证重试、基于 sessionEpoch 与 refreshSeq 的双防乱序刷新保护。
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
  const [menusLocale, setMenusLocale] = useState<SupportedLocale | null>(initial.menusLocale);
  const [hydrateError, setHydrateError] = useState<HydrateErrorInfo | null>(null);
  const [hydrateAttempt, setHydrateAttempt] = useState<number>(() => (initial.shouldHydrate ? 1 : 0));
  const [sessionEpoch, setSessionEpoch] = useState<number>(0);

  const tokenRef = useRef<string | null>(initial.token);
  const sessionEpochRef = useRef<number>(0);
  const refreshSeqRef = useRef<number>(0);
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
    setSessionEpoch(sessionEpochRef.current);
    refreshSeqRef.current += 1;
    abortHydration();
    removeStoredToken();
    tokenRef.current = null;
    setToken(null);
    setUser(null);
    setMenusLocale(null);
    setHydrateError(null);
    setStatus('unauthenticated');
    onSessionChangeRef.current?.();
  }, [abortHydration]);

  const setSession = useCallback(
    (nextToken: string, nextUser: AuthUser, nextMenusLocale?: SupportedLocale | null) => {
      const prevToken = tokenRef.current;
      sessionEpochRef.current += 1;
      setSessionEpoch(sessionEpochRef.current);
      refreshSeqRef.current += 1;
      abortHydration();
      writeStoredToken(nextToken);
      tokenRef.current = nextToken;
      setToken(nextToken);
      setUser(nextUser);
      setMenusLocale(normalizeSupportedLocale(nextMenusLocale) ?? null);
      setHydrateError(null);
      setStatus('authenticated');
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
    sessionEpochRef.current += 1;
    setSessionEpoch(sessionEpochRef.current);
    refreshSeqRef.current += 1;
    abortHydration();
    removeStoredToken();
    tokenRef.current = null;
    setToken(null);
    setUser(null);
    setMenusLocale(null);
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

  const refreshUser = useCallback(
    async (options?: RefreshUserOptions): Promise<AuthUser> => {
      const activeToken = tokenRef.current;
      if (!activeToken) {
        throw new ApiAuthError('Authentication required', 40100, null);
      }

      const epoch = sessionEpochRef.current;
      const seq = ++refreshSeqRef.current;
      const controller = new AbortController();
      const expectedLocale = options?.expectedLocale;
      const isCurrentRound = options?.isCurrentRound;

      const isRequestStillCurrent = (): boolean => {
        if (epoch !== sessionEpochRef.current || seq !== refreshSeqRef.current) {
          return false;
        }
        if (expectedLocale !== undefined && getActiveLocale() !== expectedLocale) {
          return false;
        }
        if (isCurrentRound !== undefined && !isCurrentRound()) {
          return false;
        }
        return true;
      };

      try {
        const fetchedResult = await fetchCurrentUserRef.current(activeToken, controller.signal);
        const fetchedUser = isAuthUserWithLocale(fetchedResult)
          ? fetchedResult.user
          : fetchedResult;
        const fetchedLocale = isAuthUserWithLocale(fetchedResult)
          ? normalizeSupportedLocale(fetchedResult.menusLocale) ?? null
          : null;
        // 仅当会话世代、最新刷新序号及语言/轮次守卫均有效时原子回写 user 与 menusLocale，
        // 防止“中 -> 英(在途) -> 中”来回切换后过期英文响应覆写当前中文状态
        if (isRequestStillCurrent()) {
          setUser(fetchedUser);
          setMenusLocale(fetchedLocale);
          setHydrateError(null);
          setStatus('authenticated');
        }
        return fetchedUser;
      } catch (err: unknown) {
        if (isRequestStillCurrent() && err instanceof ApiAuthError) {
          // 仅当触发 401 的刷新仍属于当前有效会话、最新序号及当前目标语言/轮次时才清理凭证，
          // 防止旧语言或已取消轮次的迟到 401 误踢当前正常会话
          clearSession();
          notify.warning(i18n.t('common:sse.sessionExpired'), { id: 'auth-session-expired' });
        }
        // 网络故障或 5xx 保留当前已认证状态、原菜单载荷与本地令牌，原样向上抛出供调用方弹非阻塞告警
        throw err;
      }
    },
    [clearSession]
  );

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
      .then((fetchedResult) => {
        if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
          return;
        }
        const fetchedUser = isAuthUserWithLocale(fetchedResult)
          ? fetchedResult.user
          : fetchedResult;
        const fetchedLocale = isAuthUserWithLocale(fetchedResult)
          ? normalizeSupportedLocale(fetchedResult.menusLocale) ?? null
          : null;
        tokenRef.current = targetToken;
        setToken(targetToken);
        setUser(fetchedUser);
        setMenusLocale(fetchedLocale);
        setHydrateError(null);
        setStatus('authenticated');
      })
      .catch((err: unknown) => {
        if (epoch !== sessionEpochRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }

        if (err instanceof ApiAuthError) {
          sessionEpochRef.current += 1;
          setSessionEpoch(sessionEpochRef.current);
          removeStoredToken();
          tokenRef.current = null;
          setToken(null);
          setUser(null);
          setMenusLocale(null);
          setHydrateError(null);
          setStatus('unauthenticated');
          onSessionChangeRef.current?.();
          notify.warning(i18n.t('common:sse.sessionExpired'), { id: 'auth-session-expired' });
          return;
        }

        const message =
          err instanceof Error && err.message !== ''
            ? err.message
            : i18n.t('common:states.hydrateFailedMessage');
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
        if (requestToken === null || tokenRef.current === null || requestToken !== tokenRef.current) {
          return;
        }
        clearSessionRef.current();
        notify.warning(i18n.t('common:sse.sessionExpired'), { id: 'auth-session-expired' });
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

  const getSessionEpoch = useCallback((): number => sessionEpochRef.current, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      token,
      user,
      menusLocale,
      isAuthenticated: status === 'authenticated' && Boolean(token && user),
      sessionEpoch,
      getSessionEpoch,
      hydrateError,
      hasPermission,
      setSession,
      clearSession,
      logout,
      retryHydrate,
      refreshUser,
    }),
    [
      status,
      token,
      user,
      menusLocale,
      sessionEpoch,
      getSessionEpoch,
      hydrateError,
      hasPermission,
      setSession,
      clearSession,
      logout,
      retryHydrate,
      refreshUser,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

export function useAuthOptional(): AuthContextValue | null {
  return useContext(AuthContext);
}
