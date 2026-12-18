<?php

declare(strict_types=1);

use app\common\sse\SseLevel;
use app\common\sse\SsePayloadValidator;

test('SsePayloadValidator normalizes all 5 levels with defaults, ISO 8601 timezone, and safe actions', function (): void {
    $info = SsePayloadValidator::normalizeNotification([
        'level' => 'info',
        'title' => 'SPI 广告媒体同步',
        'content' => '新增 3 条回调数据',
        'category' => 'SPI 广告',
        'topic' => 'spi.ad.media',
        'duration_ms' => 8000,
        'action' => ['label' => '查看日志', 'to' => '/ops/operation-logs?tab=spi'],
    ]);

    expect($info['id'])->toStartWith('sse-');
    expect($info['level'])->toBe('info');
    expect($info['duration_ms'])->toBe(8000);
    expect($info['category'])->toBe('SPI 广告');
    expect($info['topic'])->toBe('spi.ad.media');
    expect($info['action'])->toBe(['label' => '查看日志', 'to' => '/ops/operation-logs?tab=spi']);
    expect($info['created_at'])->toMatch('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/');

    $progress = SsePayloadValidator::normalizeNotification([
        'id' => 'task-export-1',
        'level' => SseLevel::PROGRESS,
        'title' => '报表导出中',
        'content' => '已处理 65%',
        'progress' => 65.5,
    ]);
    expect($progress['id'])->toBe('task-export-1');
    expect($progress['level'])->toBe('progress');
    expect($progress['progress'])->toBe(65.5);
    expect($progress['duration_ms'])->toBeNull();

    $alert = SsePayloadValidator::normalizeNotification([
        'level' => 'alert',
        'title' => '队列积压警报',
        'content' => '失败任务数超过阈值',
        'duration_ms' => 3000,
    ]);
    expect($alert['level'])->toBe('alert');
    expect($alert['duration_ms'])->toBeNull();
});

test('SsePayloadValidator rejects invalid levels, out-of-range progress/duration, and unsafe action paths', function (): void {
    expect(static fn(): array => SsePayloadValidator::normalizeNotification([
        'level' => 'critical',
        'title' => 't',
        'content' => 'c',
    ]))->toThrow(InvalidArgumentException::class);

    expect(static fn(): array => SsePayloadValidator::normalizeNotification([
        'level' => 'progress',
        'title' => 't',
        'content' => 'c',
        'progress' => 101,
    ]))->toThrow(InvalidArgumentException::class);

    expect(static fn(): array => SsePayloadValidator::normalizeNotification([
        'level' => 'progress',
        'title' => 't',
        'content' => 'c',
        'progress' => -1,
    ]))->toThrow(InvalidArgumentException::class);

    expect(static fn(): array => SsePayloadValidator::normalizeNotification([
        'level' => 'info',
        'title' => 't',
        'content' => 'c',
        'duration_ms' => 500,
    ]))->toThrow(InvalidArgumentException::class);

    foreach (['https://evil.example/x', '//evil.example/x', 'javascript:alert(1)', '/foo\\bar', 'relative/path'] as $unsafe) {
        expect(static fn(): array => SsePayloadValidator::normalizeNotification([
            'level' => 'success',
            'title' => 't',
            'content' => 'c',
            'action' => ['label' => 'Go', 'to' => $unsafe],
        ]))->toThrow(InvalidArgumentException::class);
    }

    // 拒绝 id 中内嵌 CR/LF/NUL 等控制字符，防止 SSE 帧头注入（如伪造 event: session_revoked）
    foreach (["task-1\nevent: session_revoked", "task-1\revent: session_revoked", "task-1\0x", "\nleading"] as $maliciousId) {
        expect(static fn(): array => SsePayloadValidator::normalizeNotification([
            'id' => $maliciousId,
            'level' => 'info',
            'title' => 't',
            'content' => 'c',
        ]))->toThrow(InvalidArgumentException::class);
    }
});
