import { afterEach, describe, expect, it, vi } from 'vitest';
import { SseClient, type SseClientOptions } from '@/common/sse/client';
import {
  deriveSseTabChannelName,
  SseTabCoordinator,
  type SseBroadcastChannelLike,
  type SseManagedClient,
} from '@/common/sse/tabCoordinator';
import type { SseNotificationPayload, SseSessionRevokedPayload } from '@/common/sse/types';

function createSseStreamResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

class InMemoryBroadcastHub {
  private readonly channels = new Map<string, Set<InMemoryBroadcastChannel>>();

  create = (name: string): SseBroadcastChannelLike => {
    const channel = new InMemoryBroadcastChannel(name, this);
    let set = this.channels.get(name);
    if (!set) {
      set = new Set();
      this.channels.set(name, set);
    }
    set.add(channel);
    return channel;
  };

  broadcast(sender: InMemoryBroadcastChannel, message: unknown): void {
    const peers = this.channels.get(sender.name);
    if (!peers) {
      return;
    }
    for (const peer of peers) {
      if (peer !== sender && peer.onmessage) {
        peer.onmessage(new MessageEvent('message', { data: message }));
      }
    }
  }

  remove(channel: InMemoryBroadcastChannel): void {
    this.channels.get(channel.name)?.delete(channel);
  }
}

class InMemoryBroadcastChannel implements SseBroadcastChannelLike {
  readonly name: string;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  private readonly hub: InMemoryBroadcastHub;

  constructor(name: string, hub: InMemoryBroadcastHub) {
    this.name = name;
    this.hub = hub;
  }

  postMessage(message: unknown): void {
    this.hub.broadcast(this, message);
  }

  close(): void {
    this.hub.remove(this);
  }
}

describe('SseClient and SseTabCoordinator', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends Bearer header, reconnects with exponential backoff on non-401 stream close, and stops immediately on 401', async () => {
    vi.useFakeTimers();

    const calls: RequestInit[] = [];
    let attempt = 0;
    const notifications: SseNotificationPayload[] = [];
    const unauthorizedIds: Array<string | null> = [];

    const fetchMock: typeof fetch = vi.fn(async (_input, init) => {
      calls.push(init ?? {});
      attempt += 1;
      if (attempt === 1) {
        return createSseStreamResponse([
          'event: connected\ndata: {"connection_id":"c1"}\n\n',
          `event: notification\ndata: ${JSON.stringify({
            id: 'n-1',
            level: 'info',
            title: '任务受理',
            content: '已加入队列',
            created_at: '2026-12-15T10:00:00+08:00',
          })}\n\n`,
        ]);
      }
      return new Response(JSON.stringify({ code: 40100, msg: 'Unauthorized', data: null }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-401-sse' },
      });
    });

    const client = new SseClient({
      token: 'secret-token-xyz',
      fetchImpl: fetchMock,
      baseReconnectDelayMs: 100,
      maxReconnectDelayMs: 1000,
      jitterRatio: 0,
      onNotification: (payload) => notifications.push(payload),
      onUnauthorized: (requestId) => unauthorizedIds.push(requestId),
    });

    client.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(calls).toHaveLength(1);
    const headers = calls[0]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer secret-token-xyz');
    expect(headers['X-Request-Id']).toBeTruthy();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.id).toBe('n-1');

    // 首次流正常关闭（模拟服务端 fail-closed 或网络断流）后按 100ms 退避重连，收到 401 后立即停止重连
    await vi.advanceTimersByTimeAsync(110);
    expect(calls).toHaveLength(2);
    expect(unauthorizedIds).toEqual(['req-401-sse']);

    // 401 后绝不再发起任何重连
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it('increases backoff across repeated short-lived 200 SSE streams', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>(async () => createSseStreamResponse([]));
    const client = new SseClient({
      token: 'token',
      fetchImpl: fetchMock,
      baseReconnectDelayMs: 100,
      maxReconnectDelayMs: 1000,
      jitterRatio: 0,
    });

    client.start();
    await vi.advanceTimersByTimeAsync(0);
    let attempts = 1;
    for (const delay of [100, 200, 400, 800, 1000, 1000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetchMock).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(++attempts);
    }
    client.stop();
  });

  it('caps the final reconnect delay after applying jitter', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Network unavailable');
    });
    const client = new SseClient({ token: 'token', fetchImpl: fetchMock, random: () => 1 });

    client.start();
    await vi.advanceTimersByTimeAsync(0);
    let attempts = 1;
    for (const delay of [1200, 2400, 4800, 9600, 19200, 30000, 30000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetchMock).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(++attempts);
    }
    client.stop();
  });

  it('resets backoff after a stable connection and increases it again on short-lived streams', async () => {
    vi.useFakeTimers();
    let closeStableStream: (() => void) | undefined;
    let attempt = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      attempt += 1;
      if (attempt === 2) {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            closeStableStream = () => controller.close();
          },
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      return createSseStreamResponse([]);
    });
    const client = new SseClient({
      token: 'token',
      fetchImpl: fetchMock,
      baseReconnectDelayMs: 100,
      stableConnectionDurationMs: 1000,
      jitterRatio: 0,
    });

    client.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    closeStableStream?.();
    await vi.advanceTimersByTimeAsync(99);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(199);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    client.stop();
  });

  it.each([503, 200])('cancels an unread invalid HTTP %i response before retrying', async (status) => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      signals.push(init!.signal!);
      return new Response(new ReadableStream<Uint8Array>({ cancel: cancelled }), {
        status,
        headers: { 'Content-Type': 'text/html' },
      });
    });
    const client = new SseClient({
      token: 'token', fetchImpl: fetchMock, baseReconnectDelayMs: 100, jitterRatio: 0,
    });

    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(cancelled).toHaveBeenCalledTimes(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    client.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('cancels a response that arrives after the session has stopped', async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    let resolveResponse: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn<typeof fetch>(() => new Promise((resolve) => {
      resolveResponse = resolve;
    }));
    const client = new SseClient({ token: 'token', fetchImpl: fetchMock });

    client.start();
    client.stop();
    resolveResponse?.(new Response(new ReadableStream<Uint8Array>({ cancel: cancelled }), {
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    await vi.advanceTimersByTimeAsync(60000);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending SSE reader on stop without reconnecting', async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(
      new ReadableStream<Uint8Array>({ cancel: cancelled }),
      { headers: { 'Content-Type': 'text/event-stream' } }
    ));
    const client = new SseClient({ token: 'token', fetchImpl: fetchMock });

    client.start();
    await vi.advanceTimersByTimeAsync(0);
    client.stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('warns about malformed notifications without logging their contents or interrupting valid frames', async () => {
    vi.useFakeTimers();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const onNotification = vi.fn();
    const fetchMock = vi.fn<typeof fetch>(async () => createSseStreamResponse([
      'event: notification\ndata: {"private":"sensitive contents"}\n\n',
      `event: notification\ndata: ${JSON.stringify({
        id: 'valid', level: 'info', title: 'Ready', content: 'Valid notification',
        created_at: '2026-12-15T10:00:00+08:00',
      })}\n\n`,
    ]));
    const client = new SseClient({ token: 'token', fetchImpl: fetchMock, onNotification });

    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(warning).toHaveBeenCalledExactlyOnceWith('Ignored malformed SSE notification frame');
    expect(onNotification).toHaveBeenCalledOnce();
    expect(onNotification.mock.calls[0]?.[0].id).toBe('valid');
    client.stop();
  });

  it('shares 1 SSE connection for same-origin/same-user/same-token tabs, fails over on leader close, and isolates different tokens', async () => {
    vi.useFakeTimers();

    const channelA = deriveSseTabChannelName('7', 'token-alpha');
    const channelB = deriveSseTabChannelName('7', 'token-beta');
    expect(channelA).not.toBe(channelB);
    expect(channelA).not.toContain('token-alpha');

    const hub = new InMemoryBroadcastHub();
    const createdClients: Array<{ token: string; opts: SseClientOptions; stopped: boolean }> = [];

    const createClient = (opts: SseClientOptions): SseManagedClient => {
      const record = { token: opts.token, opts, stopped: false };
      createdClients.push(record);
      return {
        start: () => undefined,
        stop: () => {
          record.stopped = true;
        },
      };
    };

    const tab1Notifs: SseNotificationPayload[] = [];
    const tab2Notifs: SseNotificationPayload[] = [];
    const tab1Revoked: SseSessionRevokedPayload[] = [];
    const tab2Revoked: SseSessionRevokedPayload[] = [];
    const tokenBRevoked: SseSessionRevokedPayload[] = [];

    const tab1 = new SseTabCoordinator({
      userId: '7',
      token: 'token-alpha',
      tabId: 'tab-a-1',
      electionDelayMs: 30,
      heartbeatIntervalMs: 100,
      leaseTimeoutMs: 300,
      createChannel: hub.create,
      createClient,
      onNotification: (n) => tab1Notifs.push(n),
      onSessionRevoked: (r) => tab1Revoked.push(r),
    });
    const tab2 = new SseTabCoordinator({
      userId: '7',
      token: 'token-alpha',
      tabId: 'tab-a-2',
      electionDelayMs: 30,
      heartbeatIntervalMs: 100,
      leaseTimeoutMs: 300,
      createChannel: hub.create,
      createClient,
      onNotification: (n) => tab2Notifs.push(n),
      onSessionRevoked: (r) => tab2Revoked.push(r),
    });
    // 同一账号但持有不同 Token B：必须隔离在独立频道并独立建连
    const tabOtherToken = new SseTabCoordinator({
      userId: '7',
      token: 'token-beta',
      tabId: 'tab-b-1',
      electionDelayMs: 30,
      heartbeatIntervalMs: 100,
      leaseTimeoutMs: 300,
      createChannel: hub.create,
      createClient,
      onSessionRevoked: (r) => tokenBRevoked.push(r),
    });

    tab1.start();
    await vi.advanceTimersByTimeAsync(40);
    expect(tab1.getRole()).toBe('leader');

    tab2.start();
    await vi.advanceTimersByTimeAsync(40);
    expect(tab2.getRole()).toBe('follower');

    tabOtherToken.start();
    await vi.advanceTimersByTimeAsync(40);
    expect(tabOtherToken.getRole()).toBe('leader');

    // token-alpha 仅创建 1 条连接，token-beta 独立创建 1 条连接
    expect(createdClients.filter((c) => c.token === 'token-alpha')).toHaveLength(1);
    expect(createdClients.filter((c) => c.token === 'token-beta')).toHaveLength(1);

    // 主 Tab 1 收到通知 -> 同步广播到从 Tab 2
    const alphaClient = createdClients.find((c) => c.token === 'token-alpha')!;
    alphaClient.opts.onNotification?.({
      id: 'n-broadcast-1',
      level: 'success',
      title: '完成',
      content: '已同步至多标签页',
      createdAt: '2026-12-15T10:00:00+08:00',
      category: null,
      topic: null,
      durationMs: 5000,
      progress: null,
      action: null,
    });
    expect(tab1Notifs).toHaveLength(1);
    expect(tab2Notifs).toHaveLength(1);

    // 主 Tab 1 关闭后，同 Token 的从 Tab 2 自动竞选接管成为新 Leader
    tab1.stop();
    await vi.advanceTimersByTimeAsync(50);
    expect(tab2.getRole()).toBe('leader');
    expect(createdClients.filter((c) => c.token === 'token-alpha')).toHaveLength(2);

    // 精准吊销 token-alpha：仅踢出 Tab 2，同账号不同令牌的 token-beta 不受任何影响
    const tab2Client = createdClients.filter((c) => c.token === 'token-alpha')[1]!;
    tab2Client.opts.onSessionRevoked?.({ reason: 'session_revoked', revokedAt: '2026-12-15T10:01:00+08:00' });
    expect(tab2Revoked).toHaveLength(1);
    expect(tab1Revoked).toHaveLength(0);
    expect(tokenBRevoked).toHaveLength(0);
    expect(tabOtherToken.getRole()).toBe('leader');

    tabOtherToken.stop();
  });
});
