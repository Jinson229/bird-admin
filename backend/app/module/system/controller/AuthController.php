<?php

declare(strict_types=1);

namespace app\module\system\controller;

use app\common\audit\AuditLog;
use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\http\JsonResponder;
use app\module\system\service\AuthService;
use app\module\system\validator\ChangePasswordValidator;
use app\module\system\validator\LoginValidator;
use support\Container;
use support\Response;
use Webman\Http\Request;

/**
 * 管理员认证与个人会话控制器。
 * 直接复用 Webman 原生 Request::post() 与 Request::getRealIp(true) 能力，严禁直接接触数据库。
 */
final class AuthController
{
    private ?AuthService $authService;

    public function __construct(?AuthService $authService = null)
    {
        $this->authService = $authService;
    }

    #[AuditLog('管理员登录', enabled: false)]
    public function login(Request $request): Response
    {
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = LoginValidator::validateInput($body);
        $clientIp = $request->getRealIp(true);
        $userAgent = (string) ($request->header('User-Agent') ?? '');

        $data = $this->resolveService()->login(
            $validated['username'],
            $validated['password'],
            $clientIp,
            $userAgent
        );

        return JsonResponder::success($data);
    }

    public function me(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $data = $this->resolveService()->me($auth);

        return JsonResponder::success($data);
    }

    #[AuditLog('退出登录', enabled: false)]
    public function logout(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $clientIp = $request->getRealIp(true);
        $userAgent = (string) ($request->header('User-Agent') ?? '');

        $this->resolveService()->logout($auth, $clientIp, $userAgent);

        return JsonResponder::success(null, 'Logged out');
    }

    #[AuditLog('修改个人密码', recordBody: false)]
    public function changePassword(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = ChangePasswordValidator::validateInput($body);

        $this->resolveService()->changePassword(
            $auth,
            $validated['current_password'],
            $validated['new_password']
        );

        return JsonResponder::success(null, 'Password updated');
    }

    private static function requireAuthContext(): AuthContext
    {
        $ctx = AuthContext::current();
        if ($ctx === null) {
            throw new AuthException('Authentication required');
        }

        return $ctx;
    }

    private function resolveService(): AuthService
    {
        if ($this->authService !== null) {
            return $this->authService;
        }

        $resolved = Container::get(AuthService::class);

        return $resolved instanceof AuthService ? $resolved : new AuthService();
    }
}
