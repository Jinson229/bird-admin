import { httpClient } from '@/common/http/client';
import type { PageResult } from '@/common/types/api';
import type {
  LoginLogDetailRecord,
  LoginLogListQuery,
  LoginLogRecord,
  OperationLogDetailRecord,
  OperationLogListQuery,
  OperationLogRecord,
  OpsId,
} from '../types';

/** 分页查询登录审计日志摘要列表，透传 AbortSignal 防筛选与翻页竞态。 */
export async function listOpsLoginLogs(
  query: LoginLogListQuery,
  signal?: AbortSignal
): Promise<PageResult<LoginLogRecord>> {
  const params = new URLSearchParams();
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));

  if (query.username && query.username.trim() !== '') {
    params.set('username', query.username.trim());
  }
  if (query.client_ip && query.client_ip.trim() !== '') {
    params.set('client_ip', query.client_ip.trim());
  }
  if (query.action) {
    params.set('action', query.action);
  }
  if (query.status === '0' || query.status === '1') {
    params.set('status', query.status);
  }
  if (query.request_id && query.request_id.trim() !== '') {
    params.set('request_id', query.request_id.trim());
  }
  if (query.start_time && query.start_time.trim() !== '') {
    params.set('start_time', query.start_time.trim());
  }
  if (query.end_time && query.end_time.trim() !== '') {
    params.set('end_time', query.end_time.trim());
  }
  if (query.sort_by) {
    params.set('sort_by', query.sort_by);
  }
  if (query.sort_dir) {
    params.set('sort_dir', query.sort_dir);
  }

  return httpClient.get<PageResult<LoginLogRecord>>(
    `/api/v1/ops/login-logs?${params.toString()}`,
    {
      signal,
    }
  );
}

/** 查询单条登录日志完整详情（需 ops:login-log:view 权限）。 */
export async function getOpsLoginLog(
  id: OpsId,
  signal?: AbortSignal
): Promise<LoginLogDetailRecord> {
  return httpClient.get<LoginLogDetailRecord>(
    `/api/v1/ops/login-logs/${encodeURIComponent(String(id))}`,
    {
      signal,
    }
  );
}

/** 分页查询操作审计日志摘要列表，透传 AbortSignal 防筛选与翻页竞态。 */
export async function listOpsOperationLogs(
  query: OperationLogListQuery,
  signal?: AbortSignal
): Promise<PageResult<OperationLogRecord>> {
  const params = new URLSearchParams();
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));

  if (query.username && query.username.trim() !== '') {
    params.set('username', query.username.trim());
  }
  if (query.method) {
    params.set('method', query.method);
  }
  if (query.path && query.path.trim() !== '') {
    params.set('path', query.path.trim());
  }
  if (query.route_name && query.route_name.trim() !== '') {
    params.set('route_name', query.route_name.trim());
  }
  if (query.permission_code && query.permission_code.trim() !== '') {
    params.set('permission_code', query.permission_code.trim());
  }
  if (query.http_status && query.http_status.trim() !== '') {
    params.set('http_status', query.http_status.trim());
  }
  if (query.request_id && query.request_id.trim() !== '') {
    params.set('request_id', query.request_id.trim());
  }
  if (query.start_time && query.start_time.trim() !== '') {
    params.set('start_time', query.start_time.trim());
  }
  if (query.end_time && query.end_time.trim() !== '') {
    params.set('end_time', query.end_time.trim());
  }
  if (query.sort_by) {
    params.set('sort_by', query.sort_by);
  }
  if (query.sort_dir) {
    params.set('sort_dir', query.sort_dir);
  }

  return httpClient.get<PageResult<OperationLogRecord>>(
    `/api/v1/ops/operation-logs?${params.toString()}`,
    { signal }
  );
}

/** 查询单条操作日志完整脱敏详情（需 ops:operation-log:view 权限）。 */
export async function getOpsOperationLog(
  id: OpsId,
  signal?: AbortSignal
): Promise<OperationLogDetailRecord> {
  return httpClient.get<OperationLogDetailRecord>(
    `/api/v1/ops/operation-logs/${encodeURIComponent(String(id))}`,
    { signal }
  );
}
