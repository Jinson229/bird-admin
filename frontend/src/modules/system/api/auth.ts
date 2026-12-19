import {
  mapBackendAuthUser,
  resolveMenusLocaleFromMeta,
  type AuthUserWithLocale,
  type BackendAuthUser,
} from '@/common/auth/AuthProvider';
import { httpClient } from '@/common/http/client';
import type {
  BackendLoginResponse,
  ChangePasswordPayload,
  LoginResult,
  OnlineSessionListResponse,
  ProfileRecord,
  RevokeOtherSessionsResult,
  UpdateProfilePayload,
} from '../types';

/**
 * 管理员登录：显式跳过全局 401 清理拦截，将密码错误/限流错误留给登录表单呈现，
 * 显式映射后端 is_super_admin -> isSuperAdmin，并透传响应 Content-Language / 请求语言快照。
 */
export async function loginAdmin(username: string, password: string): Promise<LoginResult> {
  const { data: raw, contentLanguage, requestLocale } =
    await httpClient.requestWithMeta<BackendLoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: { username, password },
      skipUnauthorizedHandler: true,
    });

  return {
    accessToken: raw.access_token,
    expiresIn: raw.expires_in,
    user: mapBackendAuthUser(raw.user),
    menusLocale: resolveMenusLocaleFromMeta(contentLanguage, requestLocale),
  };
}

export async function fetchCurrentAdmin(signal?: AbortSignal): Promise<AuthUserWithLocale> {
  const { data: raw, contentLanguage, requestLocale } =
    await httpClient.requestWithMeta<BackendAuthUser>('/api/v1/auth/me', {
      method: 'GET',
      signal,
    });
  return {
    user: mapBackendAuthUser(raw),
    menusLocale: resolveMenusLocaleFromMeta(contentLanguage, requestLocale),
  };
}

export async function logoutAdmin(): Promise<void> {
  await httpClient.post('/api/v1/auth/logout', undefined, { skipUnauthorizedHandler: true });
}

export async function changeCurrentPassword(payload: ChangePasswordPayload): Promise<void> {
  await httpClient.put('/api/v1/auth/password', payload);
}

export async function fetchCurrentProfile(signal?: AbortSignal): Promise<ProfileRecord> {
  return httpClient.get<ProfileRecord>('/api/v1/auth/profile', { signal });
}

export async function updateCurrentProfile(payload: UpdateProfilePayload): Promise<ProfileRecord> {
  return httpClient.put<ProfileRecord>('/api/v1/auth/profile', payload);
}

export async function fetchCurrentSessions(
  signal?: AbortSignal
): Promise<OnlineSessionListResponse> {
  return httpClient.get<OnlineSessionListResponse>('/api/v1/auth/sessions', { signal });
}

export async function revokeCurrentSession(sessionId: string): Promise<void> {
  await httpClient.delete(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`);
}

export async function revokeOtherCurrentSessions(): Promise<RevokeOtherSessionsResult> {
  return httpClient.post<RevokeOtherSessionsResult>('/api/v1/auth/sessions/revoke-others');
}
