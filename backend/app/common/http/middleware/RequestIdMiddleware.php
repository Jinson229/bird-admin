<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\http\RequestId;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;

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
