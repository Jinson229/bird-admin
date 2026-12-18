<?php

declare(strict_types=1);

use app\common\sse\SseConfig;

test('SseConfig derives distinct Redis Pub/Sub channels across APP_ENV, REDIS_DATABASE, and DB_DATABASE', function (): void {
    $localDb0 = SseConfig::resolveRedisChannel(null, 'local', 0, 'bird_admin', 'key-a');
    $localDb15 = SseConfig::resolveRedisChannel(null, 'local', 15, 'bird_admin', 'key-a');
    $testingDb0 = SseConfig::resolveRedisChannel(null, 'testing', 0, 'bird_admin', 'key-a');
    $prodDb0 = SseConfig::resolveRedisChannel(null, 'production', 0, 'bird_admin_prod', 'key-a');
    $sameLocal = SseConfig::resolveRedisChannel('', 'LOCAL', 0, 'bird_admin', 'key-a');

    expect($localDb0)->toBe($sameLocal);
    expect($localDb0)->not->toBe($localDb15);
    expect($localDb0)->not->toBe($testingDb0);
    expect($localDb0)->not->toBe($prodDb0);
    expect($localDb15)->not->toBe($testingDb0);
    expect($localDb0)->toStartWith('bird:local:db0:');
    expect($localDb0)->toEndWith(':sse:dispatch');
});

test('SseConfig honors explicit SSE_REDIS_CHANNEL override and config/sse.php loads safe defaults', function (): void {
    $explicit = SseConfig::resolveRedisChannel('  custom:prod:sse  ', 'production', 0, 'bird_admin', 'key');
    expect($explicit)->toBe('custom:prod:sse');

    /** @var array<string, mixed> $loaded */
    $loaded = require dirname(__DIR__, 3) . '/config/sse.php';
    expect($loaded['redis_channel'])->toBeString()->not->toBe('');
    expect($loaded['heartbeat_interval'])->toBeGreaterThanOrEqual(5);
    expect($loaded['session_revalidate_interval'])->toBeGreaterThanOrEqual(5);
    expect($loaded['pubsub_probe_interval'])->toBeGreaterThanOrEqual(5);
    expect($loaded['max_connections_per_user'])->toBeGreaterThanOrEqual(1);
    expect($loaded['max_send_buffer_size'])->toBeGreaterThanOrEqual(4096);
    expect($loaded['close_grace_timeout_ms'])->toBeGreaterThanOrEqual(50);
});
