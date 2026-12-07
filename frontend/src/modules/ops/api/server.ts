import { httpClient } from '@/common/http/client';
import type { ServerMonitorData } from '../types';

/** 获取只读服务运行态（当前 Worker 指标、宿主机磁盘与 MySQL/Redis 实时探活），透传 AbortSignal 防并发乱序。 */
export async function getOpsServerStatus(signal?: AbortSignal): Promise<ServerMonitorData> {
  return httpClient.get<ServerMonitorData>('/api/v1/ops/server', { signal });
}
