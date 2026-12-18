import { SseClient, type SseClientOptions } from './client';
import { sha256Hex } from './sha256';
import type {
  SseConnectionStatus,
  SseNotificationPayload,
  SseSessionRevokedPayload,
} from './types';

/** 兼容原生 BroadcastChannel 与测试替身的最小频道接口。 */
export interface SseBroadcastChannelLike {
  readonly name: string;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface SseManagedClient {
  start(): void;
  stop(): void;
}

export interface SseTabCoordinatorOptions {
  readonly userId: string;
  readonly token: string;
  readonly tabId?: string;
  readonly electionDelayMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly leaseTimeoutMs?: number;
  readonly createChannel?: (name: string) => SseBroadcastChannelLike | null;
  readonly createClient?: (clientOptions: SseClientOptions) => SseManagedClient;
  readonly fetchImpl?: typeof fetch;
  readonly baseUrl?: string;
  readonly onNotification?: (payload: SseNotificationPayload) => void;
  readonly onSessionRevoked?: (payload: SseSessionRevokedPayload) => void;
  readonly onUnauthorized?: (requestId: string | null) => void;
  readonly onMalformedFrame?: (rawData: string) => void;
  readonly onStatusChange?: (status: SseConnectionStatus) => void;
  readonly onRoleChange?: (role: 'leader' | 'follower' | 'standalone') => void;
}

type CoordinatorWireMessage =
  | { readonly type: 'probe_leader'; readonly tabId: string }
  | { readonly type: 'claim'; readonly tabId: string }
  | { readonly type: 'heartbeat'; readonly tabId: string }
  | { readonly type: 'release'; readonly tabId: string }
  | { readonly type: 'notification'; readonly tabId: string; readonly payload: SseNotificationPayload }
  | { readonly type: 'session_revoked'; readonly tabId: string; readonly payload: SseSessionRevokedPayload }
  | { readonly type: 'unauthorized'; readonly tabId: string; readonly requestId: string | null };

function isWireMessage(value: unknown): value is CoordinatorWireMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.type === 'string' && typeof record.tabId === 'string';
}

function generateTabId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `tab-${random}`;
}

/**
 * 基于 (userId, token) 派生不可逆多标签页协调频道名：
 * 严格限定复用范围为「同源 + 同账号 + 同 Token」，绝不暴露明文 Token，
 * 且同账号不同 Token 落入独立频道互不干扰，避免精准吊销单一会话时连带登出另一有效会话。
 */
export function deriveSseTabChannelName(userId: string, token: string): string {
  const digest = sha256Hex(`bird-sse-tab:${userId}:${token}`).slice(0, 24);
  return `bird:sse:tab:${digest}`;
}

function defaultCreateChannel(name: string): SseBroadcastChannelLike | null {
  if (typeof BroadcastChannel === 'undefined') {
    return null;
  }
  return new BroadcastChannel(name);
}

/**
 * 同源、同账号、同 Token 多标签页单 SSE 连接协调器：
 * - 同一令牌集合内仅主标签页维持 1 条 SSE 连接并向从标签页广播通知与控制事件；
 * - 主标签页关闭或租约超时时，从标签页自动竞选接管；
 * - 运行环境不支持 BroadcastChannel 时自动降级为当前标签页独立连接。
 */
export class SseTabCoordinator {
  readonly channelName: string;
  readonly tabId: string;

  private readonly options: SseTabCoordinatorOptions;
  private readonly electionDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly leaseTimeoutMs: number;
  private readonly createChannelFn: (name: string) => SseBroadcastChannelLike | null;
  private readonly createClientFn: (clientOptions: SseClientOptions) => SseManagedClient;

  private channel: SseBroadcastChannelLike | null = null;
  private client: SseManagedClient | null = null;
  private role: 'idle' | 'leader' | 'follower' | 'standalone' = 'idle';
  private leaderTabId: string | null = null;
  private stopped = false;

  private electionTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private leaseTimer: ReturnType<typeof setTimeout> | null = null;
  private unloadHandler: (() => void) | null = null;

  constructor(options: SseTabCoordinatorOptions) {
    this.options = options;
    this.channelName = deriveSseTabChannelName(options.userId, options.token);
    this.tabId = options.tabId ?? generateTabId();
    this.electionDelayMs = Math.max(10, options.electionDelayMs ?? 120);
    this.heartbeatIntervalMs = Math.max(20, options.heartbeatIntervalMs ?? 1500);
    this.leaseTimeoutMs = Math.max(this.heartbeatIntervalMs + 50, options.leaseTimeoutMs ?? 4000);
    this.createChannelFn = options.createChannel ?? defaultCreateChannel;
    this.createClientFn = options.createClient ?? ((clientOpts) => new SseClient(clientOpts));
  }

  getRole(): 'idle' | 'leader' | 'follower' | 'standalone' {
    return this.role;
  }

  start(): void {
    if (this.stopped || this.role !== 'idle') {
      return;
    }

    const ch = this.createChannelFn(this.channelName);
    if (ch === null) {
      this.role = 'standalone';
      this.options.onRoleChange?.('standalone');
      this.startUpstreamClient();
      return;
    }

    this.channel = ch;
    this.channel.onmessage = (event) => {
      if (this.stopped || !isWireMessage(event.data)) {
        return;
      }
      if (event.data.tabId === this.tabId) {
        return;
      }
      this.handleWireMessage(event.data);
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.unloadHandler = () => {
        this.stop();
      };
      window.addEventListener('beforeunload', this.unloadHandler);
    }

    this.role = 'follower';
    this.options.onRoleChange?.('follower');
    this.post({ type: 'probe_leader', tabId: this.tabId });
    this.scheduleElection(this.electionDelayMs);
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;

    const wasLeader = this.role === 'leader';
    this.clearTimers();

    if (this.unloadHandler !== null && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.unloadHandler);
      this.unloadHandler = null;
    }

    this.stopUpstreamClient();

    if (this.channel !== null) {
      if (wasLeader) {
        this.post({ type: 'release', tabId: this.tabId });
      }
      this.channel.onmessage = null;
      this.channel.close();
      this.channel = null;
    }

    this.role = 'idle';
    this.leaderTabId = null;
  }

  private handleWireMessage(message: CoordinatorWireMessage): void {
    switch (message.type) {
      case 'probe_leader':
        if (this.role === 'leader') {
          this.post({ type: 'heartbeat', tabId: this.tabId });
        }
        break;

      case 'heartbeat':
        if (this.role === 'leader') {
          // 双主冲突按 tabId 字典序确定性收敛，较大者让权避免重复建连
          if (message.tabId < this.tabId) {
            this.demoteToFollower(message.tabId);
          } else {
            this.post({ type: 'heartbeat', tabId: this.tabId });
          }
          return;
        }
        this.leaderTabId = message.tabId;
        this.clearElectionTimer();
        this.resetLeaseTimer();
        this.options.onStatusChange?.('connected');
        break;

      case 'claim':
        if (this.role === 'leader') {
          if (message.tabId < this.tabId) {
            this.demoteToFollower(message.tabId);
          } else {
            this.post({ type: 'heartbeat', tabId: this.tabId });
          }
          return;
        }
        this.leaderTabId = message.tabId;
        this.clearElectionTimer();
        this.resetLeaseTimer();
        break;

      case 'release':
        if (this.role === 'follower' && (this.leaderTabId === null || this.leaderTabId === message.tabId)) {
          this.leaderTabId = null;
          this.clearLeaseTimer();
          this.scheduleElection(15);
        }
        break;

      case 'notification':
        this.options.onNotification?.(message.payload);
        break;

      case 'session_revoked':
        this.stop();
        this.options.onSessionRevoked?.(message.payload);
        break;

      case 'unauthorized':
        this.stop();
        this.options.onUnauthorized?.(message.requestId);
        break;
    }
  }

  private becomeLeader(): void {
    if (this.stopped || this.role === 'leader') {
      return;
    }
    this.clearTimers();
    this.role = 'leader';
    this.leaderTabId = this.tabId;
    this.options.onRoleChange?.('leader');

    this.post({ type: 'claim', tabId: this.tabId });
    this.heartbeatTimer = setInterval(() => {
      if (!this.stopped && this.role === 'leader') {
        this.post({ type: 'heartbeat', tabId: this.tabId });
      }
    }, this.heartbeatIntervalMs);

    this.startUpstreamClient();
  }

  private demoteToFollower(newLeaderTabId: string): void {
    this.clearTimers();
    this.stopUpstreamClient();
    this.role = 'follower';
    this.leaderTabId = newLeaderTabId;
    this.options.onRoleChange?.('follower');
    this.resetLeaseTimer();
  }

  private startUpstreamClient(): void {
    this.stopUpstreamClient();
    const client = this.createClientFn({
      token: this.options.token,
      fetchImpl: this.options.fetchImpl,
      baseUrl: this.options.baseUrl,
      onStatusChange: (status) => {
        this.options.onStatusChange?.(status);
      },
      onNotification: (payload) => {
        if (this.role === 'leader') {
          this.post({ type: 'notification', tabId: this.tabId, payload });
        }
        this.options.onNotification?.(payload);
      },
      onSessionRevoked: (payload) => {
        if (this.role === 'leader') {
          this.post({ type: 'session_revoked', tabId: this.tabId, payload });
        }
        this.stop();
        this.options.onSessionRevoked?.(payload);
      },
      onUnauthorized: (requestId) => {
        if (this.role === 'leader') {
          this.post({ type: 'unauthorized', tabId: this.tabId, requestId });
        }
        this.stop();
        this.options.onUnauthorized?.(requestId);
      },
      onMalformedFrame: (rawData) => {
        this.options.onMalformedFrame?.(rawData);
      },
    });

    this.client = client;
    client.start();
  }

  private stopUpstreamClient(): void {
    if (this.client !== null) {
      const current = this.client;
      this.client = null;
      current.stop();
    }
  }

  private scheduleElection(delayMs: number): void {
    this.clearElectionTimer();
    this.electionTimer = setTimeout(() => {
      this.electionTimer = null;
      if (!this.stopped && this.role === 'follower' && this.leaderTabId === null) {
        this.becomeLeader();
      }
    }, delayMs);
  }

  private resetLeaseTimer(): void {
    this.clearLeaseTimer();
    this.leaseTimer = setTimeout(() => {
      this.leaseTimer = null;
      if (!this.stopped && this.role === 'follower') {
        this.leaderTabId = null;
        this.becomeLeader();
      }
    }, this.leaseTimeoutMs);
  }

  private clearElectionTimer(): void {
    if (this.electionTimer !== null) {
      clearTimeout(this.electionTimer);
      this.electionTimer = null;
    }
  }

  private clearLeaseTimer(): void {
    if (this.leaseTimer !== null) {
      clearTimeout(this.leaseTimer);
      this.leaseTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearElectionTimer();
    this.clearLeaseTimer();
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private post(message: CoordinatorWireMessage): void {
    try {
      this.channel?.postMessage(message);
    } catch {
      // 频道已关闭时忽略
    }
  }
}
