<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\http\RequestId;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;

/**
 * 链路标识中间件：在请求入口解析或生成 X-Request-Id，并在响应头原样回写（不写入 JSON Body）。
 */
final class RequestIdMiddleware implements MiddlewareInterface
{
    public function process(Request $request, callable $handler): Response
    {
        $requestId = RequestId::resolve($request);

        /** @var Response $response */
        $response = $handler($request);
        $response->withHeader(RequestId::HEADER, $requestId);

        return $response;
    }
}
