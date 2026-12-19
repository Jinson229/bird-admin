import { resolveDefaultApiBaseUrl } from '@/common/http/client';
import { getActiveLocale } from '@/common/i18n/localeBridge';
import { SseStreamParser } from './parser';
import {
  parseSseNotificationData,
  parseSseSessionRevokedData,
  type ParsedSseFrame,
  type SseConnectionStatus,
  type SseNotificationPayload,
  type SseSessionRevokedPayload,
} from './types';

export const DEFAULT_SSE_NOTIFICATIONS_PATH = '/api/v1/sse/notifications';

export interface SseClientOptions {
  readonly token: string;
  readonly path?: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly baseReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
  readonly stableConnectionDurationMs?: number;
  readonly jitterRatio?: number;
  readonly random?: () => number;
  readonly onStatusChange?: (status: SseConnectionStatus) => void;
  readonly onNotification?: (payload: SseNotificationPayload) => void;
  readonly onSessionRevoked?: (payload: SseSessionRevokedPayload) => void;
  readonly onUnauthorized?: (requestId: string | null) => void;
  readonly onMalformedFrame?: (rawData: string) => void;
}

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function joinUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}

/**
 * 基于 fetch ReadableStream 的受控 SSE 流式客户端：
 * - 通过 Authorization: Bearer <token> 与 X-Request-Id 建连，绝不把令牌暴露在 URL Query；
 * - HTTP 401 或收到 event: session_revoked 立即停止重连并上报会话失效；
 * - 网络抖动、5xx 或服务端存储故障 fail-closed 断流时按带抖动指数退避自动重连；
 * - stop() 立即取消在途请求与重连定时器，保证登出/切号/卸载零泄漏。
 */
export class SseClient {
  private readonly options: SseClientOptions;
  private readonly url: string;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly stableConnectionDurationMs: number;
  private readonly jitterRatio: number;
  private readonly randomFn: () => number;

  private stopped = false;
  private started = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private abortController: AbortController | null = null;
  private activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  constructor(options: SseClientOptions) {
    this.options = options;
    const baseUrl = options.baseUrl ?? resolveDefaultApiBaseUrl();
    const path = options.path ?? DEFAULT_SSE_NOTIFICATIONS_PATH;
    this.url = joinUrl(baseUrl, path);
    this.baseReconnectDelayMs = Math.max(50, options.baseReconnectDelayMs ?? 1000);
    this.maxReconnectDelayMs = Math.max(this.baseReconnectDelayMs, options.maxReconnectDelayMs ?? 30000);
    this.stableConnectionDurationMs = Math.max(1000, options.stableConnectionDurationMs ?? 30000);
    this.jitterRatio = Math.min(0.5, Math.max(0, options.jitterRatio ?? 0.2));
    this.randomFn = options.random ?? Math.random;
  }

  start(): void {
    if (this.started || this.stopped) {
      return;
    }
    this.started = true;
    void this.connectLoop();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.clearReconnectTimer();
    if (this.abortController !== null) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.activeReader !== null) {
      const reader = this.activeReader;
      this.activeReader = null;
      void reader.cancel().catch(() => undefined);
    }
    this.options.onStatusChange?.('closed');
  }

  private async connectLoop(): Promise<void> {
    if (this.stopped) {
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;
    this.options.onStatusChange?.(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');

    const fetchFn = this.options.fetchImpl ?? globalThis.fetch;
    const requestId = generateRequestId();
    let responseBody: ReadableStream<Uint8Array> | null = null;
    let connectedAt: number | null = null;

    try {
      const response = await fetchFn(this.url, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Accept-Language': getActiveLocale(),
          'Cache-Control': 'no-cache',
          Authorization: `Bearer ${this.options.token}`,
          'X-Request-Id': requestId,
        },
        signal: controller.signal,
      });
      responseBody = response.body;

      if (this.stopped) {
        return;
      }

      if (response.status === 401) {
        const respRequestId = response.headers.get('X-Request-Id') ?? requestId;
        this.stop();
        this.options.onUnauthorized?.(respRequestId);
        return;
      }

      const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
      if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
        return;
      }

      // 只在连接持续稳定后重置退避，避免服务端反复返回 200 后立即断流造成重连潮。
      connectedAt = Date.now();
      this.options.onStatusChange?.('connected');

      await this.readStream(response.body);
    } catch {
      // 网络异常与非鉴权断流统一在释放当前请求后退避重连。
    } finally {
      controller.abort();
      if (responseBody !== null && !responseBody.locked) {
        // 错误响应也可能持续输出；取消响应体，防止重试或登出后遗留旧连接。
        void responseBody.cancel().catch(() => undefined);
      }
      if (this.abortController === controller) {
        this.abortController = null;
      }
      if (!this.stopped) {
        if (connectedAt !== null && Date.now() - connectedAt >= this.stableConnectionDurationMs) {
          this.reconnectAttempt = 0;
        }
        this.scheduleReconnect();
      }
    }
  }

  private async readStream(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader();
    this.activeReader = reader;
    const decoder = new TextDecoder('utf-8');
    const parser = new SseStreamParser();

    try {
      while (!this.stopped) {
        const result = await reader.read();
        if (result.done) {
          break;
        }
        const chunkText = decoder.decode(result.value, { stream: true });
        for (const frame of parser.feed(chunkText)) {
          this.handleFrame(frame);
          if (this.stopped) {
            return;
          }
        }
      }

      if (!this.stopped) {
        const remaining = decoder.decode();
        if (remaining !== '') {
          for (const frame of parser.feed(remaining)) {
            this.handleFrame(frame);
            if (this.stopped) {
              return;
            }
          }
        }
        for (const frame of parser.flush()) {
          this.handleFrame(frame);
          if (this.stopped) {
            return;
          }
        }
      }
    } finally {
      if (this.activeReader === reader) {
        this.activeReader = null;
      }
      try {
        reader.releaseLock();
      } catch {
        // 已释放时忽略
      }
    }
  }

  private handleFrame(frame: ParsedSseFrame): void {
    if (frame.event === 'connected') {
      this.options.onStatusChange?.('connected');
      return;
    }

    if (frame.event === 'session_revoked') {
      const payload = parseSseSessionRevokedData(frame.data);
      this.stop();
      this.options.onSessionRevoked?.(payload);
      return;
    }

    if (frame.event === 'notification') {
      const payload = parseSseNotificationData(frame.data);
      if (payload === null) {
        if (this.options.onMalformedFrame) {
          this.options.onMalformedFrame(frame.data);
        } else {
          console.warn('Ignored malformed SSE notification frame');
        }
        return;
      }
      this.options.onNotification?.(payload);
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) {
      return;
    }

    const exponent = Math.min(this.reconnectAttempt, 10);
    const rawDelay = Math.min(this.maxReconnectDelayMs, this.baseReconnectDelayMs * 2 ** exponent);
    const jitterFactor = 1 + (this.randomFn() * 2 - 1) * this.jitterRatio;
    const delayMs = Math.min(this.maxReconnectDelayMs, Math.max(50, Math.round(rawDelay * jitterFactor)));

    this.reconnectAttempt += 1;
    this.options.onStatusChange?.('reconnecting');
    this.clearReconnectTimer();

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLoop();
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
