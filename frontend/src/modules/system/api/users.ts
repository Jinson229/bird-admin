import { httpClient } from '@/common/http/client';
import type { PageResult } from '@/common/types/api';
import type {
  CreateUserPayload,
  ResetPasswordPayload,
  SystemUserRecord,
  UpdateUserPayload,
  UserListQuery,
} from '../types';

/** 组装分页与筛选查询串，透传 AbortSignal 防止高频筛选与翻页竞态。 */
export async function listSystemUsers(
  query: UserListQuery,
  signal?: AbortSignal
): Promise<PageResult<SystemUserRecord>> {
  const params = new URLSearchParams();
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));

  if (query.username && query.username.trim() !== '') {
    params.set('username', query.username.trim());
  }
  if (query.nickname && query.nickname.trim() !== '') {
    params.set('nickname', query.nickname.trim());
  }
  if (query.status === '0' || query.status === '1') {
    params.set('status', query.status);
  }
  if (query.dept_id && query.dept_id.trim() !== '' && query.dept_id !== 'all') {
    params.set('dept_id', query.dept_id.trim());
    if (query.include_children === false) {
      params.set('include_children', '0');
    }
  }
  if (query.role_id && query.role_id.trim() !== '' && query.role_id !== 'all') {
    params.set('role_id', query.role_id.trim());
  }
  if (query.sort_by) {
    params.set('sort_by', query.sort_by);
  }
  if (query.sort_dir) {
    params.set('sort_dir', query.sort_dir);
  }

  return httpClient.get<PageResult<SystemUserRecord>>(
    `/api/v1/system/users?${params.toString()}`,
    { signal }
  );
}

export async function getSystemUser(
  id: number | string,
  signal?: AbortSignal
): Promise<SystemUserRecord> {
  return httpClient.get<SystemUserRecord>(`/api/v1/system/users/${id}`, { signal });
}

export async function createSystemUser(payload: CreateUserPayload): Promise<SystemUserRecord> {
  return httpClient.post<SystemUserRecord>('/api/v1/system/users', payload);
}

export async function updateSystemUser(
  id: number | string,
  payload: UpdateUserPayload
): Promise<SystemUserRecord> {
  return httpClient.put<SystemUserRecord>(`/api/v1/system/users/${id}`, payload);
}

export async function resetSystemUserPassword(
  id: number | string,
  payload: ResetPasswordPayload
): Promise<void> {
  await httpClient.put(`/api/v1/system/users/${id}/password`, payload);
}

export async function kickSystemUser(id: number | string): Promise<void> {
  await httpClient.post(`/api/v1/system/users/${id}/kick`);
}

export async function deleteSystemUser(id: number | string): Promise<void> {
  await httpClient.delete(`/api/v1/system/users/${id}`);
}
