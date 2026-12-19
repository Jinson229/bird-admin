<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\exception\ForbiddenException;
use app\common\i18n\Translator;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;
use Webman\Route\Route;

/**
 * 路由级权限码授权中间件：直接读取 Webman 原生路由参数（public / auth_only / permission），
 * 除显式公开与仅需登录路由外，未声明权限码或用户无对应权限一律返回 HTTP 403。
 */
final class PermissionMiddleware implements MiddlewareInterface
{
    public const string ROUTE_PARAM_AUTH_ONLY = 'auth_only';

    public const string ROUTE_PARAM_PERMISSION = 'permission';

    public function process(Request $request, callable $handler): Response
    {
        if (AuthMiddleware::isPublicRequest($request)) {
            /** @var Response $response */
            $response = $handler($request);

            return $response;
        }

        $authContext = AuthContext::current();
        if ($authContext === null) {
            throw new AuthException(Translator::trans('auth.authentication_required'));
        }

        if (self::routeParam($request->route, self::ROUTE_PARAM_AUTH_ONLY) === true) {
            /** @var Response $response */
            $response = $handler($request);

            return $response;
        }

        $requiredPermission = self::routeParam($request->route, self::ROUTE_PARAM_PERMISSION);
        if (!is_string($requiredPermission) || trim($requiredPermission) === '') {
            throw new ForbiddenException(Translator::trans('auth.route_missing_permission'));
        }

        if (!$authContext->hasPermission($requiredPermission)) {
            throw new ForbiddenException(Translator::trans(
                'auth.missing_permission',
                ['permission' => $requiredPermission]
            ));
        }

        /** @var Response $response */
        $response = $handler($request);

        return $response;
    }

    private static function routeParam(?Route $route, string $name): mixed
    {
        if ($route === null) {
            return null;
        }

        return $route->param($name);
    }
}
