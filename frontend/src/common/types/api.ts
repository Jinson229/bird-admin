export interface ApiEnvelope<T> {
  code: number;
  msg: string;
  data: T;
  errors?: Record<string, string[]>;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface HealthCheckData {
  status: string;
  timestamp: string;
}
