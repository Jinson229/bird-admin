<?php

declare(strict_types=1);

use app\common\i18n\LocaleMiddleware;
use app\common\i18n\RequestLocale;
use support\Response;
use Webman\Context;
use Webman\Http\Request;

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('RequestLocale parses Accept-Language by q weight and primary subtag', function (): void {
    expect(RequestLocale::parseAcceptLanguage('en-US,en;q=0.9,zh-CN;q=0.8'))->toBe(RequestLocale::LOCALE_EN)
        ->and(RequestLocale::parseAcceptLanguage('zh-CN,zh;q=0.9,en-US;q=0.8'))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::parseAcceptLanguage('fr-FR,en-GB;q=0.7,zh-CN;q=0.9'))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::parseAcceptLanguage('zh-CN;q=0.5,en;q=0.9'))->toBe(RequestLocale::LOCALE_EN)
        ->and(RequestLocale::parseAcceptLanguage('en-US;q=0,zh-CN;q=0.8'))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::parseAcceptLanguage('en_US'))->toBe(RequestLocale::LOCALE_EN)
        ->and(RequestLocale::parseAcceptLanguage('zh_CN'))->toBe(RequestLocale::LOCALE_ZH_CN);
});

test('RequestLocale safely falls back to zh_CN on missing, unsupported, or malformed Accept-Language', function (): void {
    expect(RequestLocale::parseAcceptLanguage(null))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::parseAcceptLanguage(''))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::parseAcceptLanguage('fr-FR,de;q=0.8'))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::parseAcceptLanguage('../../etc/passwd'))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::parseAcceptLanguage('en-US;q=invalid'))->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and(RequestLocale::normalize('../en'))->toBeNull()
        ->and(RequestLocale::toHttpTag('en'))->toBe('en-US')
        ->and(RequestLocale::toHttpTag('zh_CN'))->toBe('zh-CN');
});

test('LocaleMiddleware isolates consecutive requests in persistent memory and writes Content-Language', function (): void {
    $middleware = new LocaleMiddleware();

    $enRequest = new Request("GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\nAccept-Language: en-US,en;q=0.9\r\n\r\n");
    $enObserved = null;
    $enResponse = $middleware->process($enRequest, static function () use (&$enObserved): Response {
        $enObserved = RequestLocale::current();

        return new Response(200, [], 'ok');
    });

    expect($enObserved)->toBe(RequestLocale::LOCALE_EN)
        ->and($enResponse->getHeader(RequestLocale::CONTENT_HEADER))->toBe('en-US');

    // Simulate persistent worker next request (even before Context::destroy or after Context::destroy)
    Context::destroy();
    $defaultRequest = new Request("GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\n\r\n");
    $defaultObserved = null;
    $defaultResponse = $middleware->process($defaultRequest, static function () use (&$defaultObserved): Response {
        $defaultObserved = RequestLocale::current();

        return new Response(200, [], 'ok');
    });

    expect($defaultObserved)->toBe(RequestLocale::LOCALE_ZH_CN)
        ->and($defaultResponse->getHeader(RequestLocale::CONTENT_HEADER))->toBe('zh-CN');

    // Also verify overwriting within same worker even if Context was not destroyed yet
    $middleware->process($enRequest, static fn(): Response => new Response(200, [], 'ok'));
    expect(RequestLocale::current())->toBe(RequestLocale::LOCALE_EN);

    $middleware->process($defaultRequest, static fn(): Response => new Response(200, [], 'ok'));
    expect(RequestLocale::current())->toBe(RequestLocale::LOCALE_ZH_CN);
});
