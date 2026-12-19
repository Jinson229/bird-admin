<?php

declare(strict_types=1);

namespace app\module\system\controller;

use app\common\audit\AuditLog;
use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\http\JsonResponder;
use app\common\i18n\Translator;
use app\module\system\service\RoleService;
use app\module\system\validator\RoleListValidator;
use support\Container;
use support\Response;
use Webman\Http\Request;

/**
 * 角色管理控制器（分页列表、启用角色下拉选项、详情、创建、编辑授权、受保护硬删）。
 * 严禁引用 DB 或任何 Table 类，所有并发锁、防提权与版本号维护收敛在 RoleService。
 */
final class RoleController
{
    private ?RoleService $roleService;

    public function __construct(?RoleService $roleService = null)
    {
        $this->roleService = $roleService;
    }

    public function index(Request $request): Response
    {
        $query = $request->get();
        /** @var array<string, mixed> $input */
        $input = is_array($query) ? $query : [];
        $filters = RoleListValidator::validateInput($input);

        return JsonResponder::success($this->resolveService()->list($filters));
    }

    /**
     * 仅需认证即可访问的启用态最小角色列表（解耦管理员页面分配角色对 system:role:list 的权限依赖）。
     */
    public function options(Request $request): Response
    {
        return JsonResponder::success($this->resolveService()->listEnabledOptions());
    }

    public function grantOptions(Request $request): Response
    {
        return JsonResponder::success($this->resolveService()->listGrantOptions(self::requireAuthContext()));
    }

    public function show(Request $request, int $id): Response
    {
        return JsonResponder::success($this->resolveService()->detail($id));
    }

    #[AuditLog('system.role.create')]
    public function store(Request $request): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];

        return JsonResponder::success($this->resolveService()->create($actor, $body));
    }

    #[AuditLog('system.role.update')]
    public function update(Request $request, int $id): Response
    {
        $actor = self::requireAuthContext();
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];

        return JsonResponder::success($this->resolveService()->update($actor, $id, $body));
    }

    #[AuditLog('system.role.delete')]
    public function destroy(Request $request, int $id): Response
    {
        $actor = self::requireAuthContext();
        $this->resolveService()->delete($actor, $id);

        return JsonResponder::success(null, 'Role deleted');
    }

    private static function requireAuthContext(): AuthContext
    {
        $ctx = AuthContext::current();
        if ($ctx === null) {
            throw new AuthException(Translator::trans('auth.authentication_required'));
        }

        return $ctx;
    }

    private function resolveService(): RoleService
    {
        if ($this->roleService !== null) {
            return $this->roleService;
        }

        $resolved = Container::get(RoleService::class);

        return $resolved instanceof RoleService ? $resolved : new RoleService();
    }
}
