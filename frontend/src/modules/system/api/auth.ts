import { mapBackendAuthUser, type AuthUser, type BackendAuthUser } from '@/common/auth/AuthProvider';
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
 * 并显式映射后端 is_super_admin -> isSuperAdmin。
 */
export async function loginAdmin(username: string, password: string): Promise<LoginResult> {
  const raw = await httpClient.post<BackendLoginResponse>(
    '/api/v1/auth/login',
    { username, password },
    { skipUnauthorizedHandler: true }
  );

  return {
    accessToken: raw.access_token,
    expiresIn: raw.expires_in,
    user: mapBackendAuthUser(raw.user),
  };
}

export async function fetchCurrentAdmin(signal?: AbortSignal): Promise<AuthUser> {
  const raw = await httpClient.get<BackendAuthUser>('/api/v1/auth/me', { signal });
  return mapBackendAuthUser(raw);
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
