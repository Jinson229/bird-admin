import { httpClient } from '@/common/http/client';
import type { PageResult } from '@/common/types/api';
import type {
  CreateRolePayload,
  RoleDetailRecord,
  RoleGrantMenuNode,
  RoleListQuery,
  RoleOptionRecord,
  RoleRecord,
  UpdateRolePayload,
} from '../types';

/** 分页查询角色列表，透传 AbortSignal 防高频筛选与翻页竞态。 */
export async function listSystemRoles(
  query: RoleListQuery,
  signal?: AbortSignal
): Promise<PageResult<RoleRecord>> {
  const params = new URLSearchParams();
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));

  if (query.code && query.code.trim() !== '') {
    params.set('code', query.code.trim());
  }
  if (query.name && query.name.trim() !== '') {
    params.set('name', query.name.trim());
  }
  if (query.status === '0' || query.status === '1') {
    params.set('status', query.status);
  }
  if (query.data_scope) {
    params.set('data_scope', query.data_scope);
  }
  if (query.sort_by) {
    params.set('sort_by', query.sort_by);
  }
  if (query.sort_dir) {
    params.set('sort_dir', query.sort_dir);
  }

  return httpClient.get<PageResult<RoleRecord>>(`/api/v1/system/roles?${params.toString()}`, {
    signal,
  });
}

/** 查询启用态最小角色列表（仅需登录，供用户页面多角色分配消费）。 */
export async function listSystemRoleOptions(signal?: AbortSignal): Promise<RoleOptionRecord[]> {
  return httpClient.get<RoleOptionRecord[]>('/api/v1/system/roles/options', { signal });
}

export async function getSystemRole(
  id: number | string,
  signal?: AbortSignal
): Promise<RoleDetailRecord> {
  return httpClient.get<RoleDetailRecord>(`/api/v1/system/roles/${id}`, { signal });
}

export async function createSystemRole(payload: CreateRolePayload): Promise<RoleDetailRecord> {
  return httpClient.post<RoleDetailRecord>('/api/v1/system/roles', payload);
}

export async function updateSystemRole(
  id: number | string,
  payload: UpdateRolePayload
): Promise<RoleDetailRecord> {
  return httpClient.put<RoleDetailRecord>(`/api/v1/system/roles/${id}`, payload);
}

export async function deleteSystemRole(id: number | string): Promise<void> {
  await httpClient.delete(`/api/v1/system/roles/${id}`);
}

/** 角色写权限专用授权树，不依赖菜单管理列表权限。 */
export async function listSystemRoleGrantOptions(signal?: AbortSignal): Promise<RoleGrantMenuNode[]> {
  return httpClient.get<RoleGrantMenuNode[]>('/api/v1/system/roles/grant-options', { signal });
}
