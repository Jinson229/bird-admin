/**
 * ops 运维管理前端模块类型定义（strict TS，零 any）。
 * 列表与详情严格遵循后端字段隔离契约：列表不含 user_agent / request_query / request_body / error_message。
 */

export type OpsId = string | number;

export type SortDirection = 'asc' | 'desc';

export type LoginActionValue = 'login' | 'logout';

export interface LoginLogRecord {
  readonly id: OpsId;
  readonly user_id: OpsId | null;
  readonly username: string;
  readonly nickname: string | null;
  readonly action: LoginActionValue;
  readonly status: 0 | 1;
  readonly reason: string;
  readonly client_ip: string;
  readonly request_id: string | null;
  readonly created_at: string | null;
}

export interface LoginLogDetailRecord extends LoginLogRecord {
  readonly user_agent: string;
}

export interface LoginLogListQuery {
  readonly page: number;
  readonly page_size: number;
  readonly username?: string;
  readonly client_ip?: string;
  readonly action?: LoginActionValue;
  readonly status?: '0' | '1';
  readonly request_id?: string;
  readonly start_time?: string;
  readonly end_time?: string;
  readonly sort_by?: 'id' | 'created_at' | 'status';
  readonly sort_dir?: SortDirection;
}

export type OperationMethodValue = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface OperationLogRecord {
  readonly id: OpsId;
  readonly user_id: OpsId | null;
  readonly username: string;
  readonly nickname: string | null;
  readonly method: string;
  readonly path: string;
  readonly route_name: string | null;
  readonly permission_code: string | null;
  readonly action_label: string;
  readonly http_status: number;
  readonly response_code: number;
  readonly duration_ms: number;
  readonly client_ip: string;
  readonly request_id: string | null;
  readonly created_at: string | null;
}

export interface OperationLogDetailRecord extends OperationLogRecord {
  readonly request_query: string | null;
  readonly request_body: string | null;
  readonly error_message: string;
  readonly user_agent: string;
}

export interface OperationLogListQuery {
  readonly page: number;
  readonly page_size: number;
  readonly username?: string;
  readonly method?: OperationMethodValue;
  readonly path?: string;
  readonly route_name?: string;
  readonly permission_code?: string;
  readonly http_status?: string;
  readonly request_id?: string;
  readonly start_time?: string;
  readonly end_time?: string;
  readonly sort_by?: 'id' | 'created_at' | 'duration_ms' | 'http_status';
  readonly sort_dir?: SortDirection;
}

export interface ServerRuntimeMetrics {
  readonly php_version: string;
  readonly sapi: string;
  readonly os: string;
  readonly timezone: string;
  readonly server_time: string;
  readonly worker_memory_bytes: number;
  readonly worker_peak_memory_bytes: number;
  readonly memory_limit: string;
  readonly worker_uptime_seconds: number;
}

export interface ServerDiskMetrics {
  readonly total_bytes: number | null;
  readonly free_bytes: number | null;
  readonly used_bytes: number | null;
  readonly usage_percent: number | null;
}

export interface DependencyProbeStatus {
  readonly status: 'ok' | 'error';
  readonly latency_ms: number | null;
  readonly version: string | null;
}

export interface ServerMonitorData {
  readonly runtime: ServerRuntimeMetrics;
  readonly disk: ServerDiskMetrics;
  readonly dependencies: {
    readonly mysql: DependencyProbeStatus;
    readonly redis: DependencyProbeStatus;
  };
}
