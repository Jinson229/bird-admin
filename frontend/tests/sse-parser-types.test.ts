import { describe, expect, it } from 'vitest';
import { SseStreamParser } from '@/common/sse/parser';
import {
  isSafeInternalSsePath,
  isValidIso8601Timestamp,
  parseSseNotificationData,
  parseSseSessionRevokedData,
} from '@/common/sse/types';

describe('SSE stream parser & Zod payload validation', () => {
  it('parses chunk-split frames, multi-line data, CRLF endings, and ignores heartbeat comments', () => {
    const parser = new SseStreamParser();

    expect(parser.feed(': ping\r\n\r\n')).toEqual([]);

    const part1 = parser.feed('event: notification\r\nid: msg-1\r\ndata: {"id":"msg-1",');
    expect(part1).toEqual([]);

    const part2 = parser.feed('\ndata: "level":"info"}\r\n\r\n');
    expect(part2).toHaveLength(1);
    expect(part2[0]).toEqual({
      event: 'notification',
      id: 'msg-1',
      retry: null,
      data: '{"id":"msg-1",\n"level":"info"}',
    });

    const flushed = parser.feed('event: session_revoked\ndata: {"reason":"kicked"}');
    expect(flushed).toEqual([]);
    expect(parser.flush()).toEqual([
      {
        event: 'session_revoked',
        id: 'msg-1',
        retry: null,
        data: '{"reason":"kicked"}',
      },
    ]);
  });

  it('validates 5 notification levels, strips unsafe action paths, and drops malformed payloads without throwing', () => {
    const validInfo = parseSseNotificationData(
      JSON.stringify({
        id: 'n-1',
        level: 'info',
        title: 'SPI 广告媒体同步',
        content: '同步完成 5 条回传',
        created_at: '2026-12-15T10:00:00+08:00',
        category: 'SPI 广告',
        topic: 'spi.ad.media',
        duration_ms: 7000,
        action: { label: '查看日志', to: '/ops/operation-logs' },
      })
    );
    expect(validInfo).not.toBeNull();
    expect(validInfo?.durationMs).toBe(7000);
    expect(validInfo?.action).toEqual({ label: '查看日志', to: '/ops/operation-logs' });

    // 非法外部 URL action 被静默剥离，不影响通知正文渲染
    const unsafeAction = parseSseNotificationData(
      JSON.stringify({
        id: 'n-2',
        level: 'alert',
        title: '警报',
        content: '异常告警',
        created_at: '2026-12-15T10:00:00+08:00',
        duration_ms: 3000,
        action: { label: '恶意链接', to: 'https://evil.example/steal' },
      })
    );
    expect(unsafeAction).not.toBeNull();
    expect(unsafeAction?.durationMs).toBeNull();
    expect(unsafeAction?.action).toBeNull();

    // 畸形 JSON 或未知 level 被丢弃返回 null
    expect(parseSseNotificationData('{broken-json')).toBeNull();
    expect(
      parseSseNotificationData(
        JSON.stringify({
          id: 'n-bad',
          level: 'unknown',
          title: 'x',
          content: 'y',
          created_at: '2026-12-15T10:00:00+08:00',
        })
      )
    ).toBeNull();

    expect(isSafeInternalSsePath('/system/users?page=1')).toBe(true);
    expect(isSafeInternalSsePath('//evil.com')).toBe(false);
    expect(isSafeInternalSsePath('javascript:alert(1)')).toBe(false);
    expect(isSafeInternalSsePath('/a\\b')).toBe(false);

    expect(parseSseSessionRevokedData('{"reason":"kicked","revoked_at":"2026-12-15T10:00:00+08:00"}')).toEqual({
      reason: 'kicked',
      revokedAt: '2026-12-15T10:00:00+08:00',
    });
    expect(parseSseSessionRevokedData('not-json')).toEqual({
      reason: 'session_revoked',
      revokedAt: null,
    });

    // 严格校验 ISO 8601 时间戳与 id 控制字符，丢弃畸形载荷防止无时间卡片或帧污染
    expect(isValidIso8601Timestamp('2026-12-15T20:58:12+08:00')).toBe(true);
    expect(isValidIso8601Timestamp('2026-12-15T12:58:12.123Z')).toBe(true);
    for (const badTs of [
      'not-a-date',
      '2026-12-15',
      '2026-12-15T10:00:00',
      '2026-02-30T10:00:00Z',
      '2026-12-15T25:00:00+08:00',
      '2026-12-15T10:00:00+25:00',
    ]) {
      expect(isValidIso8601Timestamp(badTs)).toBe(false);
      expect(
        parseSseNotificationData(
          JSON.stringify({
            id: 'n-bad-ts',
            level: 'info',
            title: 'x',
            content: 'y',
            created_at: badTs,
          })
        )
      ).toBeNull();
    }

    for (const badId of ['task-1\nevent: session_revoked', 'task-1\rx', 'task-1\0x']) {
      expect(
        parseSseNotificationData(
          JSON.stringify({
            id: badId,
            level: 'info',
            title: 'x',
            content: 'y',
            created_at: '2026-12-15T20:58:12+08:00',
          })
        )
      ).toBeNull();
    }
  });
});
