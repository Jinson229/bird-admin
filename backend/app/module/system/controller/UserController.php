<?php

declare(strict_types=1);

namespace app\module\system\controller;

use app\common\audit\AuditLog;
use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\http\JsonResponder;
use app\common\i18n\Translator;
use app\module\system\service\UserService;
use app\module\system\validator\ResetPasswordValidator;
use app\module\system\validator\UserListValidator;
use app\module\system\validator\UserValidator;
use support\Container;
use support\Response;
use Webman\Http\Request;

/**
 * 管理员账号管理控制器（分页列表、详情、创建、编辑、重置密码、强制下线、受保护硬删）。
 * 直接复用 Webman 原生 Request::post() 与路由正则参数 {id:[1-9]\d*}，严禁引用 DB 或任何 Table 类。
 */
final class UserController
{
    private ?UserService $userService;

    public function __construct(?UserService $userService = null)
    {
        $this->userService = $userService;
    }

    public function index(Request $request): Response
    {
        $actor = self::requireAuthContext();
        $query = $request->get();
        /** @var array<string, mixed> $input */
        $input = is_array($query) ? $query : [];
        $filters = UserListValidator::validateInput($input);

        return JsonResponder::success($this->resolveService()->list($filters, $actor));
    }

    public function show(Request $request, int $id): Response
    {
        $actor = self::requireAuthContext();

        return JsonResponder::success($this->resolveService()->detail($id, $actor));
    }

    #[AuditLog('system.user.create')]
    public function store(Request $request): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = UserValidator::validateCreate($body);

        return JsonResponder::success($this->resolveService()->create($validated, $actor));
    }

    #[AuditLog('system.user.update')]
    public function update(Request $request, int $id): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = UserValidator::validateUpdate($body);

        return JsonResponder::success($this->resolveService()->update($actor, $id, $validated));
    }

    #[AuditLog('system.user.reset_password', recordBody: false)]
    public function resetPassword(Request $request, int $id): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = ResetPasswordValidator::validateInput($body);

        $this->resolveService()->resetPassword($actor, $id, $validated['new_password']);

        return JsonResponder::success(null, 'Password reset');
    }

    #[AuditLog('system.user.kick')]
    public function kick(Request $request, int $id): Response
    {
        $actor = self::requireAuthContext();
        $this->resolveService()->kick($actor, $id);

        return JsonResponder::success(null, 'User sessions revoked');
    }

    #[AuditLog('system.user.delete')]
    public function destroy(Request $request, int $id): Response
    {
        $actor = self::requireAuthContext();
        $this->resolveService()->delete($actor, $id);

        return JsonResponder::success(null, 'User deleted');
    }

    private static function requireAuthContext(): AuthContext
    {
        $ctx = AuthContext::current();
        if ($ctx === null) {
            throw new AuthException(Translator::trans('auth.authentication_required'));
        }

        return $ctx;
    }

    private function resolveService(): UserService
    {
        if ($this->userService !== null) {
            return $this->userService;
        }

        $resolved = Container::get(UserService::class);

        return $resolved instanceof UserService ? $resolved : new UserService();
    }
}
