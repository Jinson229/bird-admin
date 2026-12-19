<?php

declare(strict_types=1);

use app\common\exception\AuthException;
use app\common\exception\ForbiddenException;
use app\common\exception\Handler;
use app\common\exception\MethodNotAllowedException;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\common\http\RequestId;
use app\common\i18n\RequestLocale;
use Illuminate\Database\RecordNotFoundException;
use Monolog\Logger;
use support\exception\InputTypeException;
use support\exception\PageNotFoundException;
use support\validation\ValidationException as WebmanValidationException;
use Webman\Context;
use Webman\Http\Request;

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

function makeHttpRequest(string $path, array $headers = []): Request
{
    $raw = "GET {$path} HTTP/1.1\r\nHost: localhost\r\n";
    foreach ($headers as $name => $value) {
        $raw .= "{$name}: {$value}\r\n";
    }
    $raw .= "\r\n";

    return new Request($raw);
}

test('Handler renders Webman PageNotFoundException as real HTTP 404 for both JSON and plain requests', function (): void {
    $handler = new Handler(new Logger('test'), false);

    $jsonRequest = makeHttpRequest('/unknown', ['Accept' => 'application/json', 'X-Request-Id' => 'req-404-json-01']);
    $jsonResponse = $handler->render($jsonRequest, new PageNotFoundException());
    /** @var array<string, mixed> $jsonBody */
    $jsonBody = json_decode((string) $jsonResponse->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($jsonResponse->getStatusCode())->toBe(404)
        ->and($jsonResponse->getHeader(RequestId::HEADER))->toBe('req-404-json-01')
        ->and($jsonResponse->getHeader(RequestLocale::CONTENT_HEADER))->toBe('zh-CN')
        ->and($jsonBody)->toBe([
            'code' => 40400,
            'msg' => '请求的资源不存在',
            'data' => null,
        ]);

    Context::destroy();

    $enRequest = makeHttpRequest('/unknown', ['Accept-Language' => 'en-US']);
    $enResponse = $handler->render($enRequest, new PageNotFoundException());
    /** @var array<string, mixed> $enBody */
    $enBody = json_decode((string) $enResponse->rawBody(), true, 512, JSON_THROW_ON_ERROR);
    expect($enResponse->getStatusCode())->toBe(404)
        ->and($enResponse->getHeader(RequestLocale::CONTENT_HEADER))->toBe('en-US')
        ->and($enBody['msg'])->toBe('Resource not found');

    Context::destroy();

    $plainRequest = makeHttpRequest('/unknown');
    $plainResponse = $handler->render($plainRequest, new PageNotFoundException());
    /** @var array<string, mixed> $plainBody */
    $plainBody = json_decode((string) $plainResponse->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($plainResponse->getStatusCode())->toBe(404)
        ->and($plainResponse->getHeader(RequestId::HEADER))->toBeString()->not->toBe('')
        ->and($plainBody['code'])->toBe(40400)
        ->and($plainBody['data'])->toBeNull();
});

test('Handler renders 401, 403, 404, 405, and 422 exceptions with unified JSON envelope', function (): void {
    $handler = new Handler(new Logger('test'), false);

    $cases = [
        [new AuthException('Token missing'), 401, 40100],
        [new ForbiddenException('No access'), 403, 40300],
        [new NotFoundException('Missing'), 404, 40400],
        [new RecordNotFoundException('Record missing'), 404, 40400],
        [new MethodNotAllowedException(), 405, 40500],
        [new ValidationException('Invalid', ['page_size' => ['Max 100']]), 422, 42200],
        [new InputTypeException('Bad type'), 422, 42200],
        [new WebmanValidationException('Field required', 400), 422, 42200],
    ];

    foreach ($cases as [$exception, $status, $code]) {
        Context::destroy();
        $request = makeHttpRequest('/api/v1/test');
        $response = $handler->render($request, $exception);
        /** @var array<string, mixed> $body */
        $body = json_decode((string) $response->rawBody(), true, 512, JSON_THROW_ON_ERROR);

        expect($response->getStatusCode())->toBe($status)
            ->and($body['code'])->toBe($code)
            ->and($body['data'])->toBeNull()
            ->and($response->getHeader(RequestId::HEADER))->toBeString()->not->toBe('');

        if ($status === 422) {
            expect($body['errors'])->toBeArray()->not->toBeEmpty();
        }
    }
});

test('Handler hides sensitive internal details and SQL when debug is false', function (): void {
    $handler = new Handler(new Logger('test'), false);
    $request = makeHttpRequest('/api/v1/boom', ['X-Request-Id' => 'req-boom-500-01']);

    $response = $handler->render(
        $request,
        new RuntimeException('SQLSTATE[42S02]: SELECT * FROM secret_table at /var/www/secret.php')
    );
    /** @var array<string, mixed> $body */
    $body = json_decode((string) $response->rawBody(), true, 512, JSON_THROW_ON_ERROR);

    expect($response->getStatusCode())->toBe(500)
        ->and($response->getHeader(RequestId::HEADER))->toBe('req-boom-500-01')
        ->and($response->getHeader(RequestLocale::CONTENT_HEADER))->toBe('zh-CN')
        ->and($body)->toBe([
            'code' => 50000,
            'msg' => '服务器内部错误，请稍后再试',
            'data' => null,
        ]);

    Context::destroy();
    $enRequest = makeHttpRequest('/api/v1/boom', ['Accept-Language' => 'en-US']);
    $enResponse = $handler->render($enRequest, new RuntimeException('SQLSTATE secret'));
    /** @var array<string, mixed> $enBody */
    $enBody = json_decode((string) $enResponse->rawBody(), true, 512, JSON_THROW_ON_ERROR);
    expect($enResponse->getStatusCode())->toBe(500)
        ->and($enResponse->getHeader(RequestLocale::CONTENT_HEADER))->toBe('en-US')
        ->and($enBody['msg'])->toBe('Internal server error');
});
