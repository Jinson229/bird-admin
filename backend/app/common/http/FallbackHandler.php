<?php

declare(strict_types=1);

namespace app\common\http;

use app\common\exception\MethodNotAllowedException;
use app\common\exception\NotFoundException;
use app\common\i18n\Translator;
use FastRoute\Dispatcher;
use support\Response;
use Webman\Http\Request;
use Webman\Route;

/**
 * 未匹配路由兜底处理器：区分路径存在但方法不支持（405）与路径不存在（404），统一走异常渲染。
 */
final class FallbackHandler
{
    public static function handle(Request $request): Response
    {
        $routeInfo = Route::dispatch(strtoupper($request->method()), $request->path());
        if (($routeInfo[0] ?? Dispatcher::NOT_FOUND) === Dispatcher::METHOD_NOT_ALLOWED) {
            throw new MethodNotAllowedException(Translator::trans('http.method_not_allowed'));
        }

        throw new NotFoundException(Translator::trans('http.not_found'));
    }
}
