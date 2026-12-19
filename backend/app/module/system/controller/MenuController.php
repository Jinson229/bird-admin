<?php

declare(strict_types=1);

namespace app\module\system\controller;

use app\common\audit\AuditLog;
use app\common\auth\AuthContext;
use app\common\exception\AuthException;
use app\common\http\JsonResponder;
use app\common\i18n\Translator;
use app\module\system\service\MenuService;
use app\module\system\validator\MenuValidator;
use support\Container;
use support\Response;
use Webman\Http\Request;

/**
 * 动态菜单与权限节点管理控制器（非分页菜单树、已注册权限码下拉选项、详情、创建、编辑、受保护硬删）。
 * 严禁引用 DB 或任何 Table 类，所有业务校验与并发锁收敛在 MenuService。
 */
final class MenuController
{
    private ?MenuService $menuService;

    public function __construct(?MenuService $menuService = null)
    {
        $this->menuService = $menuService;
    }

    public function index(Request $request): Response
    {
        $query = $request->get();
        /** @var array<string, mixed> $input */
        $input = is_array($query) ? $query : [];
        $filters = MenuValidator::validateList($input);

        return JsonResponder::success($this->resolveService()->listTree($filters));
    }

    /**
     * 返回模块注册表中全部已声明权限码选项，供前端菜单表单下拉点选。
     */
    public function permissionOptions(Request $request): Response
    {
        return JsonResponder::success($this->resolveService()->permissionOptions());
    }

    /**
     * 后台一键从已注册模块清单自动生成/幂等同步路由权限菜单树（复用 CLI 同源服务）。
     */
    #[AuditLog('system.menu.sync')]
    public function sync(Request $request): Response
    {
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = MenuValidator::validateSync($body);

        return JsonResponder::success(
            $this->resolveService()->syncModuleMenus(self::requireAuthContext(), $validated['reset']),
            'Menus synced'
        );
    }

    public function show(Request $request, int $id): Response
    {
        return JsonResponder::success($this->resolveService()->detail($id));
    }

    #[AuditLog('system.menu.create')]
    public function store(Request $request): Response
    {
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];

        return JsonResponder::success($this->resolveService()->create(self::requireAuthContext(), $body));
    }

    #[AuditLog('system.menu.update')]
    public function update(Request $request, int $id): Response
    {
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];

        return JsonResponder::success($this->resolveService()->update(self::requireAuthContext(), $id, $body));
    }

    #[AuditLog('system.menu.delete')]
    public function destroy(Request $request, int $id): Response
    {
        $this->resolveService()->delete(self::requireAuthContext(), $id);

        return JsonResponder::success(null, 'Menu deleted');
    }

    private static function requireAuthContext(): AuthContext
    {
        return AuthContext::current() ?? throw new AuthException(Translator::trans('auth.authentication_required'));
    }

    private function resolveService(): MenuService
    {
        if ($this->menuService !== null) {
            return $this->menuService;
        }

        $resolved = Container::get(MenuService::class);

        return $resolved instanceof MenuService ? $resolved : new MenuService();
    }
}
