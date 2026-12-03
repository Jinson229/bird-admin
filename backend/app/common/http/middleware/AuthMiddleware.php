<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\auth\DenyAllAuthenticator;
use app\common\http\RouteMeta;
use support\Container;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;

final class AuthMiddleware implements MiddlewareInterface
{
    private ?AuthenticatorInterface $authenticator;

    private ?RouteMeta $routeMeta;

    public function __construct(
        ?AuthenticatorInterface $authenticator = null,
        ?RouteMeta $routeMeta = null,
    ) {
        $this->authenticator = $authenticator;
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

        $authContext = $this->resolveAuthenticator()->authenticate($request);
        AuthContext::bind($authContext);

        /** @var Response $response */
        $response = $handler($request);

        return $response;
    }

    private function resolveAuthenticator(): AuthenticatorInterface
    {
        if ($this->authenticator !== null) {
            return $this->authenticator;
        }

        if (Container::has(AuthenticatorInterface::class)) {
            $resolved = Container::get(AuthenticatorInterface::class);
            if ($resolved instanceof AuthenticatorInterface) {
                return $resolved;
            }
        }

        return new DenyAllAuthenticator();
    }
}
