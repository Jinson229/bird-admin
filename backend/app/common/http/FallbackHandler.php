<?php

declare(strict_types=1);

namespace app\common\http;

use app\common\exception\MethodNotAllowedException;
use app\common\exception\NotFoundException;
use FastRoute\Dispatcher;
use support\Response;
use Webman\Http\Request;
use Webman\Route;

final class FallbackHandler
{
    public static function handle(Request $request): Response
    {
        $routeInfo = Route::dispatch(strtoupper($request->method()), $request->path());
        if (($routeInfo[0] ?? Dispatcher::NOT_FOUND) === Dispatcher::METHOD_NOT_ALLOWED) {
            throw new MethodNotAllowedException('Method not allowed');
        }

        throw new NotFoundException('Resource not found');
    }
}
