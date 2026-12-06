import { httpClient } from '@/common/http/client';
import type { DeptListQuery, DeptOptionNode, DeptTreeNode, SaveDeptPayload } from '../types';

/** 查询非分页部门树（支持名称模糊与状态精确筛选），透传 AbortSignal 防竞态。 */
export async function listSystemDepts(
  query: DeptListQuery,
  signal?: AbortSignal
): Promise<DeptTreeNode[]> {
  const params = new URLSearchParams();
  if (query.name && query.name.trim() !== '') {
    params.set('name', query.name.trim());
  }
  if (query.status === '0' || query.status === '1') {
    params.set('status', query.status);
  }
  const qs = params.toString();
  return httpClient.get<DeptTreeNode[]>(`/api/v1/system/depts${qs ? `?${qs}` : ''}`, { signal });
}

/** 查询启用态最小部门选项树（仅需认证，供管理员筛选与表单下拉复用）。 */
export async function listSystemDeptOptions(signal?: AbortSignal): Promise<DeptOptionNode[]> {
  return httpClient.get<DeptOptionNode[]>('/api/v1/system/depts/options', { signal });
}

export async function createSystemDept(payload: SaveDeptPayload): Promise<DeptTreeNode> {
  return httpClient.post<DeptTreeNode>('/api/v1/system/depts', payload);
}

export async function updateSystemDept(
  id: number | string,
  payload: SaveDeptPayload
): Promise<DeptTreeNode> {
  return httpClient.put<DeptTreeNode>(`/api/v1/system/depts/${id}`, payload);
}

export async function deleteSystemDept(id: number | string): Promise<void> {
  await httpClient.delete(`/api/v1/system/depts/${id}`);
}
