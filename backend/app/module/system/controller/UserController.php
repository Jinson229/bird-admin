<?php

declare(strict_types=1);

namespace app\module\system\controller;

use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\http\JsonResponder;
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

    public function show(Request $request, int|string $id): Response
    {
        $actor = self::requireAuthContext();

        return JsonResponder::success($this->resolveService()->detail((int) $id, $actor));
    }

    public function store(Request $request): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = UserValidator::validateCreate($body);

        return JsonResponder::success($this->resolveService()->create($validated, $actor));
    }

    public function update(Request $request, int|string $id): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = UserValidator::validateUpdate($body);

        return JsonResponder::success($this->resolveService()->update($actor, (int) $id, $validated));
    }

    public function resetPassword(Request $request, int|string $id): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = ResetPasswordValidator::validateInput($body);

        $this->resolveService()->resetPassword($actor, (int) $id, $validated['new_password']);

        return JsonResponder::success(null, 'Password reset');
    }

    public function kick(Request $request, int|string $id): Response
    {
        $actor = self::requireAuthContext();
        $this->resolveService()->kick($actor, (int) $id);

        return JsonResponder::success(null, 'User sessions revoked');
    }

    public function destroy(Request $request, int|string $id): Response
    {
        $actor = self::requireAuthContext();
        $this->resolveService()->delete($actor, (int) $id);

        return JsonResponder::success(null, 'User deleted');
    }

    private static function requireAuthContext(): AuthContext
    {
        $ctx = AuthContext::current();
        if ($ctx === null) {
            throw new AuthException('Authentication required');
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
