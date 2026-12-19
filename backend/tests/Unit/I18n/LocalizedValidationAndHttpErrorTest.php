<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\auth\DataScopeGuard;
use app\common\auth\DenyAllAuthenticator;
use app\common\exception\Handler;
use app\common\exception\ValidationException;
use app\common\http\FallbackHandler;
use app\common\http\middleware\AuthMiddleware;
use app\common\http\middleware\PermissionMiddleware;
use app\common\http\RequestId;
use app\common\i18n\LocaleMiddleware;
use app\common\i18n\RequestLocale;
use app\common\validation\BaseValidator;
use app\common\validation\PaginationValidator;
use Monolog\Logger;
use support\exception\PageNotFoundException;
use support\Response;
use Webman\Context;
use Webman\Http\Request;
use Webman\Route;
use Webman\Route\Route as RouteObject;

final class SampleI18nValidator extends BaseValidator
{
    /** @var array<string, list<string>> */
    protected array $rules = [
        'page' => ['required', 'integer', 'min:1'],
        'remark' => ['required', 'string', 'max:5'],
    ];
}

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('BaseValidator and PaginationValidator switch between zh_CN and en cleanly in persistent memory', function (): void {
    // 1. Chinese request
    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    try {
        SampleI18nValidator::make(['page' => 'abc', 'remark' => '123456'])->validate();
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->getMessage())->toContain('页码')
            ->and($e->errors()['page'][0] ?? '')->toContain('整数')
            ->and($e->errors()['remark'][0] ?? '')->toContain('备注');
    }

    // 2. English request in same process
    RequestLocale::bind(RequestLocale::LOCALE_EN);
    try {
        SampleI18nValidator::make(['page' => 'abc', 'remark' => '123456'])->validate();
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->getMessage())->toContain('page')
            ->and($e->errors()['page'][0] ?? '')->toContain('integer')
            ->and($e->errors()['remark'][0] ?? '')->toContain('remark');
    }

    // 3. Back to Chinese — verify no leakage from English
    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    try {
        SampleI18nValidator::make(['page' => 'abc', 'remark' => '123456'])->validate();
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->errors()['page'][0] ?? '')->toContain('整数');
    }

    // 4. PaginationValidator edge cases in both languages
    $invalidCases = [
        ['page_size' => 101],
        ['page_size' => 0],
        ['page' => 0],
        ['page' => 'not-int'],
        ['page_size' => '1.5'],
    ];

    foreach ($invalidCases as $case) {
        RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
        try {
            PaginationValidator::resolve($case);
            expect()->fail('Expected ValidationException in zh_CN');
        } catch (ValidationException $e) {
            expect(preg_match('/[\x{4e00}-\x{9fff}]/u', $e->getMessage()))->toBe(1);
        }

        RequestLocale::bind(RequestLocale::LOCALE_EN);
        try {
            PaginationValidator::resolve($case);
            expect()->fail('Expected ValidationException in en');
        } catch (ValidationException $e) {
            expect(preg_match('/[\x{4e00}-\x{9fff}]/u', $e->getMessage()))->toBe(0);
        }
    }
});

test('Handler, AuthMiddleware, PermissionMiddleware, DataScopeGuard, and FallbackHandler return localized 401/403/404/405/500 with Content-Language', function (): void {
    $handler = new Handler(new Logger('test'), false);
    $localeMiddleware = new LocaleMiddleware();

    // 使用独立 FastRoute dispatcher 并在 finally 恢复，避免污染其他测试的全局路由状态
    $routeRef = new ReflectionClass(Route::class);
    $dispatcherProp = $routeRef->getProperty('dispatcher');
    $previousDispatcher = $dispatcherProp->getValue();
    $dispatcherProp->setValue(null, FastRoute\simpleDispatcher(static function (FastRoute\RouteCollector $r): void {
        $r->addRoute('GET', '/api/v1/i18n-probe', ['callback' => 'ok']);
    }));

    try {
        foreach (['zh-CN' => 'zh_CN', 'en-US' => 'en'] as $httpTag => $internal) {
            Context::destroy();
            $req = new Request("GET /api/v1/protected HTTP/1.1\r\nHost: localhost\r\nAccept-Language: {$httpTag}\r\nX-Request-Id: req-i18n-001\r\n\r\n");
            $req->route = (new RouteObject(['GET'], '/api/v1/protected', static fn(): Response => new Response()))
                ->setParams(['permission' => 'system:user:list']);

            // 401
            try {
                $localeMiddleware->process($req, static function (Request $r): Response {
                    return (new AuthMiddleware(new DenyAllAuthenticator()))->process($r, static fn(): Response => new Response());
                });
                expect()->fail('Expected 401');
            } catch (Throwable $e) {
                $res = $handler->render($req, $e);
                /** @var array<string, mixed> $body */
                $body = json_decode((string) $res->rawBody(), true, 512, JSON_THROW_ON_ERROR);
                expect($res->getStatusCode())->toBe(401)
                    ->and($res->getHeader(RequestLocale::CONTENT_HEADER))->toBe($httpTag)
                    ->and($res->getHeader(RequestId::HEADER))->toBe('req-i18n-001')
                    ->and($body['msg'])->toBe($internal === 'en' ? 'Authentication required' : '请先登录后再继续操作');
            }

            // 403 PermissionMiddleware
            Context::destroy();
            RequestLocale::resolveFromRequest($req);
            AuthContext::bind(new AuthContext(2, [], ['self_only' => true], false));
            try {
                (new PermissionMiddleware())->process($req, static fn(): Response => new Response());
                expect()->fail('Expected 403');
            } catch (Throwable $e) {
                $res = $handler->render($req, $e);
                /** @var array<string, mixed> $body */
                $body = json_decode((string) $res->rawBody(), true, 512, JSON_THROW_ON_ERROR);
                expect($res->getStatusCode())->toBe(403)
                    ->and($res->getHeader(RequestLocale::CONTENT_HEADER))->toBe($httpTag)
                    ->and($body['msg'])->toContain('system:user:list')
                    ->and($body['msg'])->toContain($internal === 'en' ? 'Missing required permission' : '缺少所需权限');
            }

            // 403 DataScopeGuard
            try {
                DataScopeGuard::assertOwnerOrScope(new AuthContext(2, [], ['self_only' => true], false), 99, 5);
                expect()->fail('Expected DataScopeGuard 403');
            } catch (Throwable $e) {
                $res = $handler->render($req, $e);
                /** @var array<string, mixed> $body */
                $body = json_decode((string) $res->rawBody(), true, 512, JSON_THROW_ON_ERROR);
                expect($res->getStatusCode())->toBe(403)
                    ->and($body['msg'])->toBe($internal === 'en' ? 'Insufficient data scope permission' : '超出当前账号的数据权限范围');
            }

            // 404 PageNotFoundException
            Context::destroy();
            $res404 = $handler->render($req, new PageNotFoundException());
            /** @var array<string, mixed> $body404 */
            $body404 = json_decode((string) $res404->rawBody(), true, 512, JSON_THROW_ON_ERROR);
            expect($res404->getStatusCode())->toBe(404)
                ->and($res404->getHeader(RequestLocale::CONTENT_HEADER))->toBe($httpTag)
                ->and($body404['msg'])->toBe($internal === 'en' ? 'Resource not found' : '请求的资源不存在');

            // 405 FallbackHandler (POST on GET-only /api/v1/i18n-probe)
            Context::destroy();
            $req405 = new Request("POST /api/v1/i18n-probe HTTP/1.1\r\nHost: localhost\r\nAccept-Language: {$httpTag}\r\n\r\n");
            RequestLocale::resolveFromRequest($req405);
            try {
                FallbackHandler::handle($req405);
                expect()->fail('Expected 405');
            } catch (Throwable $e) {
                $res405 = $handler->render($req405, $e);
                /** @var array<string, mixed> $body405 */
                $body405 = json_decode((string) $res405->rawBody(), true, 512, JSON_THROW_ON_ERROR);
                expect($res405->getStatusCode())->toBe(405)
                    ->and($res405->getHeader(RequestLocale::CONTENT_HEADER))->toBe($httpTag)
                    ->and($body405['msg'])->toBe($internal === 'en' ? 'Method not allowed' : '当前接口不支持该请求方法');
            }

            // 500 internal error
            Context::destroy();
            $res500 = $handler->render($req, new RuntimeException('secret sql dump'));
            /** @var array<string, mixed> $body500 */
            $body500 = json_decode((string) $res500->rawBody(), true, 512, JSON_THROW_ON_ERROR);
            expect($res500->getStatusCode())->toBe(500)
                ->and($res500->getHeader(RequestLocale::CONTENT_HEADER))->toBe($httpTag)
                ->and($body500['msg'])->toBe($internal === 'en' ? 'Internal server error' : '服务器内部错误，请稍后再试');
        }
    } finally {
        $dispatcherProp->setValue(null, $previousDispatcher);
    }
});
