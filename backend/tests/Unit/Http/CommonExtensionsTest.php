<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\exception\ConflictException;
use app\common\exception\Handler;
use app\common\exception\ServiceUnavailableException;
use app\common\exception\TooManyRequestsException;
use app\common\http\JsonSerializer;
use app\common\http\RequestId;
use Monolog\Logger;
use Webman\Context;
use Webman\Http\Request;

final class IpTestRequest extends Request
{
    private string $stubRemoteIp;

    public function __construct(string $rawBuffer, string $remoteIp)
    {
        parent::__construct($rawBuffer);
        $this->stubRemoteIp = $remoteIp;
    }

    public function getRemoteIp(): string
    {
        return $this->stubRemoteIp;
    }
}

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('ConflictException, TooManyRequestsException, and ServiceUnavailableException render standard envelopes with X-Request-Id', function (): void {
    $handler = new Handler(new Logger('test'), false);
    $request = new Request("GET /api/v1/system/users HTTP/1.1\r\nHost: localhost\r\nX-Request-Id: req-err-codes-01\r\n\r\n");

    $cases = [
        [new ConflictException('Username already exists'), 409, 40900],
        [new TooManyRequestsException('Too many login attempts'), 429, 42900],
        [new ServiceUnavailableException('Session store unavailable'), 503, 50300],
    ];

    foreach ($cases as [$exception, $expectedStatus, $expectedCode]) {
        $response = $handler->render($request, $exception);
        /** @var array<string, mixed> $body */
        $body = json_decode((string) $response->rawBody(), true, 512, JSON_THROW_ON_ERROR);

        expect($response->getStatusCode())->toBe($expectedStatus)
            ->and($response->getHeader(RequestId::HEADER))->toBe('req-err-codes-01')
            ->and($body['code'])->toBe($expectedCode)
            ->and($body['data'])->toBeNull();
    }
});

test('AuthContext stores request-scoped tokenHash and clears cleanly across requests', function (): void {
    $hash = hash('sha256', 'sample-token-value');
    AuthContext::bind(new AuthContext(7, ['system:user:list'], [], false, $hash));

    expect(AuthContext::current()?->tokenHash())->toBe($hash);

    Context::destroy();

    expect(AuthContext::current())->toBeNull();
});

test('JsonSerializer::formatDateTime converts MySQL DATETIME strings and DateTimeInterface to Asia/Shanghai ISO 8601 while preserving null', function (): void {
    expect(JsonSerializer::formatDateTime(null))->toBeNull()
        ->and(JsonSerializer::formatDateTime(''))->toBeNull()
        ->and(JsonSerializer::formatDateTime('2026-12-04 15:30:45'))->toBe('2026-12-04T15:30:45+08:00')
        ->and(JsonSerializer::formatDateTime(new DateTimeImmutable('2026-12-04T07:30:45+00:00')))
        ->toBe('2026-12-04T15:30:45+08:00');
});

test('Webman Request::getRealIp(true) ignores spoofed headers from public peers and honors forwarding headers from intranet proxies', function (): void {
    // 公网直连伪造 X-Forwarded-For，Webman 安全模式直接忽略并返回直连 IP
    $publicSpoofed = new IpTestRequest(
        "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 1.2.3.4\r\n\r\n",
        '8.8.8.8'
    );
    expect($publicSpoofed->getRealIp(true))->toBe('8.8.8.8');

    // 内网反代转发时正确提取转发头中的客户端 IP
    $intranetProxied = new IpTestRequest(
        "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 1.1.1.1, 10.0.0.2\r\n\r\n",
        '127.0.0.1'
    );
    expect($intranetProxied->getRealIp(true))->toBe('1.1.1.1');
});
