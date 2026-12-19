<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\config\Env;
use app\common\http\RequestId;
use app\common\i18n\RequestLocale;
use support\Response as SupportResponse;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;

/**
 * 受控跨域中间件：仅当 CORS_ALLOWED_ORIGINS 配置精确命中请求 Origin 时输出跨域头并暴露 X-Request-Id 与 Content-Language，默认同源不输出通配头。
 */
final class CorsMiddleware implements MiddlewareInterface
{
    private const string ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';

    private const string ALLOW_HEADERS = 'Authorization, Content-Type, X-Request-Id, Accept-Language';

    private const string EXPOSE_HEADERS = RequestId::HEADER . ', ' . RequestLocale::CONTENT_HEADER;

    public function process(Request $request, callable $handler): Response
    {
        if (strtoupper($request->method()) === 'OPTIONS') {
            $response = new SupportResponse(204, [], '');
            self::applyResponseHeaders($request, $response);

            return $response;
        }

        /** @var Response $response */
        $response = $handler($request);
        self::applyResponseHeaders($request, $response);

        return $response;
    }

    public static function applyResponseHeaders(Request $request, Response $response): void
    {
        $matchedOrigin = self::resolveAllowedOrigin($request);
        if ($matchedOrigin === null) {
            return;
        }

        foreach (self::corsHeaders($matchedOrigin) as $name => $value) {
            $response->withHeader($name, $value);
        }
    }

    private static function resolveAllowedOrigin(Request $request): ?string
    {
        $allowedOrigins = Env::list('CORS_ALLOWED_ORIGINS');
        if ($allowedOrigins === []) {
            return null;
        }

        $origin = $request->header('Origin');
        if (!is_string($origin) || $origin === '') {
            return null;
        }

        if (!in_array($origin, $allowedOrigins, true)) {
            return null;
        }

        return $origin;
    }

    /**
     * @return array<string, string>
     */
    private static function corsHeaders(string $origin): array
    {
        return [
            'Access-Control-Allow-Origin' => $origin,
            'Access-Control-Allow-Methods' => self::ALLOW_METHODS,
            'Access-Control-Allow-Headers' => self::ALLOW_HEADERS,
            'Access-Control-Expose-Headers' => self::EXPOSE_HEADERS,
            'Vary' => 'Origin',
        ];
    }
}
