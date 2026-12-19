import { getActiveLocale } from '@/common/i18n/localeBridge';
import { normalizeSupportedLocale, type SupportedLocale } from '@/common/i18n/types';
import type { ApiEnvelope } from '@/common/types/api';
import { getBoundAuthToken, notifyBoundUnauthorized } from './authBridge';
import { ApiAuthError, ApiError, ApiForbiddenError, ApiValidationError } from './errors';

export interface HttpClientOptions {
  baseUrl?: string;
  getToken?: () => string | null;
  onUnauthorized?: (error: ApiAuthError, requestToken: string | null) => void;
  fetchImpl?: typeof fetch;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  requestId?: string;
  /** 跳过全局 401 未认证拦截（如登录接口密码错误或主动登出容错场景）。 */
  skipUnauthorizedHandler?: boolean;
}

export interface ResponseWithMeta<T> {
  data: T;
  requestId: string | null;
  /** 本次响应头 Content-Language 归一化结果（缺失或非法时为 null）。 */
  contentLanguage: SupportedLocale | null;
  /** 本次请求实际发出的 Accept-Language 归一化快照（缺失或非法时回退请求发起时刻的活动语言）。 */
  requestLocale: SupportedLocale;
}

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function joinUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeValidationErrors(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) {
    return {};
  }
  const normalized: Record<string, string[]> = {};
  for (const [field, messages] of Object.entries(value)) {
    if (Array.isArray(messages)) {
      normalized[field] = messages.map((item) => String(item));
    } else if (typeof messages === 'string') {
      normalized[field] = [messages];
    }
  }
  return normalized;
}

export function resolveDefaultApiBaseUrl(): string {
  const configured = import.meta.env.PUBLIC_API_BASE_URL;
  return typeof configured === 'string' ? configured.trim() : '';
}

/**
 * 创建统一 HTTP Client：自动注入 Bearer Token 与 X-Request-Id、透传 AbortSignal、
 * 解包 { code, msg, data } 信封并统一映射 401/403/422 异常。
 */
export function createHttpClient(options: HttpClientOptions = {}) {
  const baseUrl = options.baseUrl ?? resolveDefaultApiBaseUrl();

  async function requestWithMeta<T>(
    path: string,
    reqOptions: RequestOptions = {}
  ): Promise<ResponseWithMeta<T>> {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const method = reqOptions.method ?? 'GET';
    const headers = new Headers(reqOptions.headers);

    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json');
    }

    const activeLocaleSnapshot = getActiveLocale();
    if (!headers.has('Accept-Language')) {
      headers.set('Accept-Language', activeLocaleSnapshot);
    }
    const requestLocaleSnapshot =
      normalizeSupportedLocale(headers.get('Accept-Language')) ?? activeLocaleSnapshot;

    const outgoingRequestId = reqOptions.requestId ?? generateRequestId();
    if (!headers.has('X-Request-Id')) {
      headers.set('X-Request-Id', outgoingRequestId);
    }

    const token = options.getToken?.();
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    let serializedBody: BodyInit | undefined;
    if (reqOptions.body !== undefined) {
      if (reqOptions.body instanceof FormData || typeof reqOptions.body === 'string') {
        serializedBody = reqOptions.body;
      } else {
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        serializedBody = JSON.stringify(reqOptions.body);
      }
    }

    const response = await fetchFn(joinUrl(baseUrl, path), {
      method,
      headers,
      body: serializedBody,
      signal: reqOptions.signal,
    });

    const responseRequestId = response.headers.get('X-Request-Id');
    const contentLanguage = normalizeSupportedLocale(response.headers.get('Content-Language'));
    let parsed: unknown = null;
    const rawText = await response.text();
    if (rawText.trim() !== '') {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new ApiError('Invalid JSON response from server', response.status, response.status * 100, responseRequestId);
      }
    }

    const envelope = isRecord(parsed) ? (parsed as Partial<ApiEnvelope<T>>) : null;
    const code = typeof envelope?.code === 'number' ? envelope.code : response.status * 100;
    const msg = typeof envelope?.msg === 'string' && envelope.msg !== '' ? envelope.msg : response.statusText || 'Request failed';

    if (response.status === 401) {
      const authError = new ApiAuthError(msg, code, responseRequestId);
      if (!reqOptions.skipUnauthorizedHandler) {
        options.onUnauthorized?.(authError, token ?? null);
      }
      throw authError;
    }

    if (response.status === 403) {
      throw new ApiForbiddenError(msg, code, responseRequestId);
    }

    if (response.status === 422) {
      const errors = normalizeValidationErrors(envelope?.errors);
      throw new ApiValidationError(msg, errors, code, responseRequestId);
    }

    if (!response.ok || envelope === null || code !== 0) {
      throw new ApiError(msg, response.status, code, responseRequestId);
    }

    return {
      data: envelope.data as T,
      requestId: responseRequestId,
      contentLanguage,
      requestLocale: requestLocaleSnapshot,
    };
  }

  async function request<T>(path: string, reqOptions: RequestOptions = {}): Promise<T> {
    const result = await requestWithMeta<T>(path, reqOptions);
    return result.data;
  }

  return {
    request,
    requestWithMeta,
    get: <T>(path: string, reqOptions: Omit<RequestOptions, 'method' | 'body'> = {}) =>
      request<T>(path, { ...reqOptions, method: 'GET' }),
    post: <T>(path: string, body?: unknown, reqOptions: Omit<RequestOptions, 'method' | 'body'> = {}) =>
      request<T>(path, { ...reqOptions, method: 'POST', body }),
    put: <T>(path: string, body?: unknown, reqOptions: Omit<RequestOptions, 'method' | 'body'> = {}) =>
      request<T>(path, { ...reqOptions, method: 'PUT', body }),
    patch: <T>(path: string, body?: unknown, reqOptions: Omit<RequestOptions, 'method' | 'body'> = {}) =>
      request<T>(path, { ...reqOptions, method: 'PATCH', body }),
    delete: <T>(path: string, reqOptions: Omit<RequestOptions, 'method'> = {}) =>
      request<T>(path, { ...reqOptions, method: 'DELETE' }),
  };
}

export const httpClient = createHttpClient({
  getToken: () => getBoundAuthToken(),
  onUnauthorized: (error, requestToken) => notifyBoundUnauthorized(error, requestToken),
});
