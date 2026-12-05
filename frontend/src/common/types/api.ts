/** 后端统一 JSON 响应信封契约。 */
export interface ApiEnvelope<T> {
  code: number;
  msg: string;
  data: T;
  errors?: Record<string, string[]>;
}

/** 后端统一分页响应数据结构契约。 */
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
