import { z } from 'zod';

/** SSE 通知的 5 种正交展示级别。 */
export const SSE_NOTIFICATION_LEVELS = ['info', 'success', 'progress', 'warning', 'alert'] as const;

export type SseNotificationLevel = (typeof SSE_NOTIFICATION_LEVELS)[number];

/** 展示优先级权重：警报 > 预警 > 长任务进度 > 成功/普通通知。 */
export const SSE_LEVEL_PRIORITY: Readonly<Record<SseNotificationLevel, number>> = {
  alert: 4,
  warning: 3,
  progress: 2,
  success: 1,
  info: 1,
};

export const DEFAULT_AUTO_DISMISS_DURATION_MS = 5000;
export const MIN_AUTO_DISMISS_DURATION_MS = 1000;
export const MAX_AUTO_DISMISS_DURATION_MS = 60000;

const ISO_8601_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** 严格校验带时区的 ISO 8601 日期时间字符串，防止非法时间落入卡片导致缺失时间显示。 */
export function isValidIso8601Timestamp(value: string): boolean {
  const match = ISO_8601_TIMESTAMP_REGEX.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  if (match[7]) {
    const tzHour = Number(match[8]);
    const tzMinute = Number(match[9]);
    if (tzHour > 23 || tzMinute > 59) {
      return false;
    }
  }
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

/**
 * 校验站内安全跳转路径：仅允许单斜杠开头的相对路径，拒绝协议头、双斜杠、反斜杠与空白控制字符。
 */
export function isSafeInternalSsePath(path: string): boolean {
  const trimmed = path.trim();
  if (trimmed === '' || !trimmed.startsWith('/')) {
    return false;
  }
  if (trimmed.startsWith('//') || trimmed.includes('\\')) {
    return false;
  }
  if (/\s/.test(trimmed)) {
    return false;
  }
  if (hasControlChars(trimmed)) {
    return false;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed.replace(/^\/+/, ''))) {
    return false;
  }
  return true;
}

const rawSseActionSchema = z.object({
  label: z.string().trim().min(1).max(48),
  to: z.string().trim().min(1),
});

export const sseNotificationPayloadSchema = z
  .object({
    id: z
      .string()
      .refine((v) => !hasControlChars(v), 'SSE notification id cannot contain control characters')
      .transform((v) => v.trim())
      .refine((v) => v.length >= 1 && v.length <= 128, 'SSE notification id must be 1..128 characters'),
    level: z.enum(SSE_NOTIFICATION_LEVELS),
    title: z.string().trim().min(1).max(160),
    content: z.string().trim().min(1).max(2000),
    created_at: z
      .string()
      .trim()
      .refine(isValidIso8601Timestamp, 'SSE notification created_at must be a valid ISO 8601 timestamp'),
    category: z.string().trim().min(1).max(64).nullable().optional(),
    topic: z.string().trim().min(1).max(128).nullable().optional(),
    duration_ms: z.number().int().min(MIN_AUTO_DISMISS_DURATION_MS).max(MAX_AUTO_DISMISS_DURATION_MS).nullable().optional(),
    progress: z.number().min(0).max(100).nullable().optional(),
    action: rawSseActionSchema.nullable().optional(),
  })
  .transform((raw): SseNotificationPayload => {
    const isAutoDismiss = raw.level === 'info' || raw.level === 'success';
    const safeAction =
      raw.action && isSafeInternalSsePath(raw.action.to)
        ? { label: raw.action.label, to: raw.action.to }
        : null;

    return {
      id: raw.id,
      level: raw.level,
      title: raw.title,
      content: raw.content,
      createdAt: raw.created_at,
      category: raw.category ?? null,
      topic: raw.topic ?? null,
      durationMs: isAutoDismiss ? (raw.duration_ms ?? DEFAULT_AUTO_DISMISS_DURATION_MS) : null,
      progress: raw.level === 'progress' ? (raw.progress ?? null) : null,
      action: safeAction,
    };
  });

export interface SseNotificationAction {
  readonly label: string;
  readonly to: string;
}

export interface SseNotificationPayload {
  readonly id: string;
  readonly level: SseNotificationLevel;
  readonly title: string;
  readonly content: string;
  readonly createdAt: string;
  readonly category: string | null;
  readonly topic: string | null;
  readonly durationMs: number | null;
  readonly progress: number | null;
  readonly action: SseNotificationAction | null;
}

export const sseSessionRevokedPayloadSchema = z
  .object({
    reason: z.string().trim().min(1).default('session_revoked'),
    revoked_at: z.string().trim().optional(),
  })
  .transform((raw): SseSessionRevokedPayload => ({
    reason: raw.reason,
    revokedAt: raw.revoked_at ?? null,
  }));

export interface SseSessionRevokedPayload {
  readonly reason: string;
  readonly revokedAt: string | null;
}

export const sseConnectedPayloadSchema = z.object({
  connection_id: z.string().trim().min(1).optional(),
  user_id: z.union([z.string(), z.number()]).optional(),
  connected_at: z.string().trim().optional(),
});

export type SseConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface ParsedSseFrame {
  readonly event: string;
  readonly data: string;
  readonly id: string | null;
  readonly retry: number | null;
}

export function isAutoDismissLevel(level: SseNotificationLevel): boolean {
  return level === 'info' || level === 'success';
}

/** 严格解析并校验 notification JSON 载荷，结构非法返回 null（绝不抛异常阻断 SSE 流）。 */
export function parseSseNotificationData(rawData: string): SseNotificationPayload | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawData);
  } catch {
    return null;
  }

  const parsed = sseNotificationPayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
}

/** 严格解析 session_revoked 控制帧载荷，畸形载荷回退为安全默认原因。 */
export function parseSseSessionRevokedData(rawData: string): SseSessionRevokedPayload {
  try {
    const decoded: unknown = JSON.parse(rawData);
    const parsed = sseSessionRevokedPayloadSchema.safeParse(decoded);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // 忽略畸形 JSON，仍必须响应会话吊销控制帧
  }
  return { reason: 'session_revoked', revokedAt: null };
}
