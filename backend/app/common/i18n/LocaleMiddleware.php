<?php

declare(strict_types=1);

namespace app\common\i18n;

use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;

/**
 * 请求语言协商中间件：置于 CorsMiddleware 之后、AuthMiddleware 之前，
 * 确保认证/授权/校验等全部下游错误均按当前请求语言返回，并在响应头回写 Content-Language。
 */
final class LocaleMiddleware implements MiddlewareInterface
{
    public function process(Request $request, callable $handler): Response
    {
        $locale = RequestLocale::resolveFromRequest($request);

        /** @var Response $response */
        $response = $handler($request);
        $response->withHeader(RequestLocale::CONTENT_HEADER, RequestLocale::toHttpTag($locale));

        return $response;
    }
}
