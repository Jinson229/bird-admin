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

export interface AuthUser {
  id: string;
  username: string;
  permissions: readonly string[];
  isSuperAdmin?: boolean;
}

export interface AuthContextValue {
  token: string | null;
  user: AuthUser | null;
  isAuthenticated: boolean;
  hasPermission: (code?: string) => boolean;
  setSession: (token: string, user: AuthUser) => void;
  clearSession: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: ReactNode;
  initialToken?: string | null;
  initialUser?: AuthUser | null;
}

export function AuthProvider({
  children,
  initialToken = null,
  initialUser = null,
}: AuthProviderProps) {
  const [token, setToken] = useState<string | null>(initialToken);
  const [user, setUser] = useState<AuthUser | null>(initialUser);

  const tokenRef = useRef<string | null>(initialToken);

  const setSession = useCallback((nextToken: string, nextUser: AuthUser) => {
    tokenRef.current = nextToken;
    setToken(nextToken);
    setUser(nextUser);
  }, []);

  const clearSession = useCallback(() => {
    tokenRef.current = null;
    setToken(null);
    setUser(null);
  }, []);

  const clearSessionRef = useRef(clearSession);
  const bindingRef = useRef<HttpAuthBridgeBinding | null>(null);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    clearSessionRef.current = clearSession;
  }, [clearSession]);

  useEffect(() => {
    const binding: HttpAuthBridgeBinding = {
      getToken: () => tokenRef.current,
      onUnauthorized: () => {
        clearSessionRef.current();
      },
    };
    bindingRef.current = binding;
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
      token,
      user,
      isAuthenticated: Boolean(token && user),
      hasPermission,
      setSession,
      clearSession,
    }),
    [token, user, hasPermission, setSession, clearSession]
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
