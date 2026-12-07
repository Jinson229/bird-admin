<?php

declare(strict_types=1);

use app\common\http\RequestId;
use app\common\log\SensitiveDataProcessor;
use Monolog\DateTimeImmutable;
use Monolog\Logger;
use Webman\Context;

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('SensitiveDataProcessor redacts nested sensitive fields and injects X-Request-Id', function (): void {
    RequestId::set('req-log-trace-001');
    $processor = new SensitiveDataProcessor();

    $record = [
        'message' => 'user login attempt',
        'context' => [
            'username' => 'alice',
            'password' => 'super-secret-123',
            'Authorization' => 'Bearer abc.def.ghi',
            'nested' => [
                'access_token' => 'tok-999',
                'client_secret' => 'sec-888',
                'safe_flag' => true,
            ],
        ],
        'level' => Logger::INFO,
        'level_name' => 'INFO',
        'channel' => 'default',
        'datetime' => new DateTimeImmutable(true),
        'extra' => [
            'api_key' => 'key-123',
            'module' => 'auth',
        ],
    ];

    $processed = $processor($record);

    expect($processed['context'])->toBe([
        'username' => 'alice',
        'password' => '***',
        'Authorization' => '***',
        'nested' => [
            'access_token' => '***',
            'client_secret' => '***',
            'safe_flag' => true,
        ],
    ])
        ->and($processed['extra'])->toBe([
            'api_key' => '***',
            'module' => 'auth',
            'request_id' => 'req-log-trace-001',
        ]);
});

test('SensitiveDataProcessor::redact masks nested personal sensitive fields and custom extra fields', function (): void {
    $redacted = SensitiveDataProcessor::redact([
        'username' => 'bob',
        'email' => 'bob@example.com',
        'phone' => '13800138000',
        'profile' => [
            'mobile' => '+86 13900001111',
            'id_card' => '110101199001011234',
            'bank_card' => '6222021234567890',
            'custom_pin' => '9999',
            'nickname' => 'Bob',
        ],
    ], ['custom_pin']);

    expect($redacted)->toBe([
        'username' => 'bob',
        'email' => '***',
        'phone' => '***',
        'profile' => [
            'mobile' => '***',
            'id_card' => '***',
            'bank_card' => '***',
            'custom_pin' => '***',
            'nickname' => 'Bob',
        ],
    ]);
});
