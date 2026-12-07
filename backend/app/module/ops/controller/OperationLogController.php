<?php

declare(strict_types=1);

namespace app\module\ops\controller;

use app\common\http\JsonResponder;
use app\module\ops\service\OperationLogService;
use app\module\ops\validator\OperationLogListValidator;
use support\Container;
use support\Response;
use Webman\Http\Request;

/**
 * 操作审计日志只读控制器（仅分页摘要列表与单条详情，不提供修改或单条删除）。
 */
final class OperationLogController
{
    private ?OperationLogService $service;

    public function __construct(?OperationLogService $service = null)
    {
        $this->service = $service;
    }

    public function index(Request $request): Response
    {
        $query = $request->get();
        /** @var array<string, mixed> $input */
        $input = is_array($query) ? $query : [];
        $filters = OperationLogListValidator::validateInput($input);

        return JsonResponder::success($this->resolveService()->list($filters));
    }

    public function show(Request $request, int $id): Response
    {
        return JsonResponder::success($this->resolveService()->detail($id));
    }

    private function resolveService(): OperationLogService
    {
        if ($this->service !== null) {
            return $this->service;
        }

        $resolved = Container::get(OperationLogService::class);

        return $resolved instanceof OperationLogService ? $resolved : new OperationLogService();
    }
}
