<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\exception\ForbiddenException;
use app\common\http\RouteMeta;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;

final class PermissionMiddleware implements MiddlewareInterface
{
    private ?RouteMeta $routeMeta;

    public function __construct(?RouteMeta $routeMeta = null)
    {
        $this->routeMeta = $routeMeta;
    }

    public function process(Request $request, callable $handler): Response
    {
        $routeMeta = $this->routeMeta ?? RouteMeta::instance();
        if ($routeMeta->isPublicRequest($request)) {
            /** @var Response $response */
            $response = $handler($request);

            return $response;
        }

        $authContext = AuthContext::current();
        if ($authContext === null) {
            throw new AuthException('Authentication required');
        }

        if ($routeMeta->isAuthenticatedOnly($request->route)) {
            /** @var Response $response */
            $response = $handler($request);

            return $response;
        }

        $requiredPermission = $routeMeta->permission($request->route);
        if ($requiredPermission === null || trim($requiredPermission) === '') {
            throw new ForbiddenException('Route is missing required permission metadata');
        }

        if (!$authContext->hasPermission($requiredPermission)) {
            throw new ForbiddenException('Missing required permission: ' . $requiredPermission);
        }

        /** @var Response $response */
        $response = $handler($request);

        return $response;
    }
}
