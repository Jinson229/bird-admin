<?php

declare(strict_types=1);

namespace app\module\system\controller;

use app\common\audit\AuditLog;
use app\common\http\JsonResponder;
use app\module\system\service\DeptService;
use app\module\system\validator\DeptValidator;
use support\Container;
use support\Response;
use Webman\Http\Request;

/**
 * 组织架构部门树管理控制器（非分页部门树、启用态下拉选项树、详情、创建、编辑移动、受保护硬删）。
 * 严禁引用 DB 或任何 Table 类，所有业务逻辑与并发锁收敛在 DeptService。
 */
final class DeptController
{
    private ?DeptService $deptService;

    public function __construct(?DeptService $deptService = null)
    {
        $this->deptService = $deptService;
    }

    public function index(Request $request): Response
    {
        $query = $request->get();
        /** @var array<string, mixed> $input */
        $input = is_array($query) ? $query : [];
        $filters = DeptValidator::validateList($input);

        return JsonResponder::success($this->resolveService()->listTree($filters));
    }

    /**
     * 仅需认证即可访问的启用态最小部门选项树（解耦用户管理等页面对 system:dept:list 的权限依赖）。
     */
    public function options(Request $request): Response
    {
        return JsonResponder::success($this->resolveService()->listEnabledOptions());
    }

    public function show(Request $request, int $id): Response
    {
        return JsonResponder::success($this->resolveService()->detail($id));
    }

    #[AuditLog('system.dept.create')]
    public function store(Request $request): Response
    {
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = DeptValidator::validateCreate($body);

        return JsonResponder::success($this->resolveService()->create($validated));
    }

    #[AuditLog('system.dept.update')]
    public function update(Request $request, int $id): Response
    {
        $post = $request->post();
        /** @var array<string, mixed> $body */
        $body = is_array($post) ? $post : [];
        $validated = DeptValidator::validateUpdate($body);

        return JsonResponder::success($this->resolveService()->update($id, $validated));
    }

    #[AuditLog('system.dept.delete')]
    public function destroy(Request $request, int $id): Response
    {
        $this->resolveService()->delete($id);

        return JsonResponder::success(null, 'Department deleted');
    }

    private function resolveService(): DeptService
    {
        if ($this->deptService !== null) {
            return $this->deptService;
        }

        $resolved = Container::get(DeptService::class);

        return $resolved instanceof DeptService ? $resolved : new DeptService();
    }
}
