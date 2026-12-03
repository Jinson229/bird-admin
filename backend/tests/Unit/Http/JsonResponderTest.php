<?php

declare(strict_types=1);

use app\common\http\JsonResponder;
use app\common\http\JsonSerializer;

test('JsonSerializer normalizes ISO 8601 Asia/Shanghai timestamps, unsafe bigint IDs, and explicit nulls', function (): void {
    $utcDate = new DateTimeImmutable('2026-12-03 08:00:00', new DateTimeZone('UTC'));

    $normalized = JsonSerializer::normalize([
        'safe_id' => 9007199254740991,
        'unsafe_id' => 9007199254740993,
        'neg_unsafe_id' => -9007199254740993,
        'created_at' => $utcDate,
        'deleted_at' => null,
        'nested' => [
            'snowflake' => 9007199254740999,
            'note' => null,
        ],
    ]);

    expect($normalized)->toBe([
        'safe_id' => 9007199254740991,
        'unsafe_id' => '9007199254740993',
        'neg_unsafe_id' => '-9007199254740993',
        'created_at' => '2026-12-03T16:00:00+08:00',
        'deleted_at' => null,
        'nested' => [
            'snowflake' => '9007199254740999',
            'note' => null,
        ],
    ]);
});

test('JsonResponder formats standard success envelope without request_id in body', function (): void {
    $response = JsonResponder::success(['id' => 9007199254740993, 'optional' => null]);

    expect($response->getStatusCode())->toBe(200)
        ->and($response->getHeader('Content-Type'))->toBe('application/json; charset=utf-8');

    /** @var array<string, mixed> $decoded */
    $decoded = json_decode((string) $response->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($decoded)->toBe([
        'code' => 0,
        'msg' => 'ok',
        'data' => [
            'id' => '9007199254740993',
            'optional' => null,
        ],
    ])
        ->and(array_key_exists('request_id', $decoded))->toBeFalse();
});

test('JsonResponder formats 422 validation error envelope with field errors', function (): void {
    $errors = [
        'page_size' => ['The page_size must not exceed 100.'],
    ];

    $response = JsonResponder::error(42200, 'Validation failed', 422, $errors);

    expect($response->getStatusCode())->toBe(422);

    /** @var array<string, mixed> $decoded */
    $decoded = json_decode((string) $response->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($decoded)->toBe([
        'code' => 42200,
        'msg' => 'Validation failed',
        'data' => null,
        'errors' => $errors,
    ]);
});
