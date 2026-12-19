<?php

declare(strict_types=1);

namespace app\module\system\controller;

use app\common\audit\AuditLog;
use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\http\JsonResponder;
use app\common\i18n\Translator;
use app\module\system\service\AuthService;
use app\module\system\validator\ChangePasswordValidator;
use app\module\system\validator\LoginValidator;
use app\module\system\validator\ProfileValidator;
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

    #[AuditLog('system.auth.login', enabled: false)]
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

    #[AuditLog('system.auth.logout', enabled: false)]
    public function logout(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $clientIp = $request->getRealIp(true);
        $userAgent = (string) ($request->header('User-Agent') ?? '');

        $this->resolveService()->logout($auth, $clientIp, $userAgent);

        return JsonResponder::success(null, 'Logged out');
    }

    #[AuditLog('system.auth.change_password', recordBody: false)]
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

    public function profile(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $data = $this->resolveService()->profile($auth);

        return JsonResponder::success($data);
    }

    #[AuditLog('system.auth.update_profile')]
    public function updateProfile(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = ProfileValidator::validateUpdate($body);
        $data = $this->resolveService()->updateProfile($auth, $validated);

        return JsonResponder::success($data, 'Profile updated');
    }

    public function sessions(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $data = $this->resolveService()->listSessions($auth);

        return JsonResponder::success($data);
    }

    #[AuditLog('system.auth.revoke_session')]
    public function revokeSession(Request $request, string $sessionId): Response
    {
        $auth = self::requireAuthContext();
        $this->resolveService()->revokeSession($auth, strtolower(trim($sessionId)));

        return JsonResponder::success(null, 'Session revoked');
    }

    #[AuditLog('system.auth.revoke_other_sessions')]
    public function revokeOtherSessions(Request $request): Response
    {
        $auth = self::requireAuthContext();
        $data = $this->resolveService()->revokeOtherSessions($auth);

        return JsonResponder::success($data, 'Other sessions revoked');
    }

    private static function requireAuthContext(): AuthContext
    {
        $ctx = AuthContext::current();
        if ($ctx === null) {
            throw new AuthException(Translator::trans('auth.authentication_required'));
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
