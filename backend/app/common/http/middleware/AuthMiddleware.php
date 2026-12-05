<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\auth\AuthContext;
use app\common\auth\AuthenticatorInterface;
use app\common\auth\DenyAllAuthenticator;
use support\Container;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;

/**
 * 默认拒绝认证中间件：直接读取 Webman 原生路由参数（$request->route->param('public')）放行显式公开路由，
 * 其余请求交由容器绑定的 AuthenticatorInterface 认证并绑定请求级 AuthContext。
 */
final class AuthMiddleware implements MiddlewareInterface
{
    public const string ROUTE_PARAM_PUBLIC = 'public';

    private ?AuthenticatorInterface $authenticator;

    public function __construct(?AuthenticatorInterface $authenticator = null)
    {
        $this->authenticator = $authenticator;
    }

    public function process(Request $request, callable $handler): Response
    {
        if (self::isPublicRequest($request)) {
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

    /**
     * 仅放行通过 Route::setParams(['public' => true]) 显式标记的公开路由，以及未匹配由 fallback 渲染 404/405 的请求。
     */
    public static function isPublicRequest(Request $request): bool
    {
        if ($request->route !== null) {
            return $request->route->param(self::ROUTE_PARAM_PUBLIC) === true;
        }

        // 未命中路由且无控制器/动作（将交由 Route::fallback 渲染 404/405）
        return $request->controller === '' && $request->action === '';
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
