import { httpClient } from '@/common/http/client';
import type {
  CreateMenuPayload,
  MenuListQuery,
  MenuPermissionOption,
  MenuTreeNode,
  SyncMenusPayload,
  SyncMenusResult,
  UpdateMenuPayload,
} from '../types';

/** 查询非分页菜单树（支持标题、状态与节点类型筛选），透传 AbortSignal 防竞态。 */
export async function listSystemMenus(
  query: MenuListQuery,
  signal?: AbortSignal
): Promise<MenuTreeNode[]> {
  const params = new URLSearchParams();
  if (query.title && query.title.trim() !== '') {
    params.set('title', query.title.trim());
  }
  if (query.status === '0' || query.status === '1') {
    params.set('status', query.status);
  }
  if (query.type === '1' || query.type === '2' || query.type === '3') {
    params.set('type', query.type);
  }
  const qs = params.toString();
  return httpClient.get<MenuTreeNode[]>(`/api/v1/system/menus${qs ? `?${qs}` : ''}`, { signal });
}

/** 查询模块注册表已声明的全部权限码下拉选项。 */
export async function listSystemMenuPermissionOptions(
  signal?: AbortSignal
): Promise<MenuPermissionOption[]> {
  return httpClient.get<MenuPermissionOption[]>('/api/v1/system/menus/permission-options', {
    signal,
  });
}

export async function createSystemMenu(payload: CreateMenuPayload): Promise<MenuTreeNode> {
  return httpClient.post<MenuTreeNode>('/api/v1/system/menus', payload);
}

export async function updateSystemMenu(
  id: number | string,
  payload: UpdateMenuPayload
): Promise<MenuTreeNode> {
  return httpClient.put<MenuTreeNode>(`/api/v1/system/menus/${id}`, payload);
}

export async function deleteSystemMenu(id: number | string): Promise<void> {
  await httpClient.delete(`/api/v1/system/menus/${id}`);
}

/** 触发后端从已注册模块清单一键生成/幂等同步路由权限菜单树。 */
export async function syncSystemMenus(
  payload: SyncMenusPayload = {}
): Promise<SyncMenusResult> {
  return httpClient.post<SyncMenusResult>('/api/v1/system/menus/sync', {
    reset: Boolean(payload.reset),
  });
}
