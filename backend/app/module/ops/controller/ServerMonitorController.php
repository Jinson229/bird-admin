<?php

declare(strict_types=1);

namespace app\module\ops\controller;

use app\common\http\JsonResponder;
use app\module\ops\service\ServerMonitorService;
use support\Container;
use support\Response;
use Webman\Http\Request;

/**
 * 服务运行态监控只读控制器（严禁接触 DB/Table 或泄露敏感凭证）。
 */
final class ServerMonitorController
{
    private ?ServerMonitorService $service;

    public function __construct(?ServerMonitorService $service = null)
    {
        $this->service = $service;
    }

    public function index(Request $request): Response
    {
        return JsonResponder::success($this->resolveService()->inspect());
    }

    private function resolveService(): ServerMonitorService
    {
        if ($this->service !== null) {
            return $this->service;
        }

        $resolved = Container::get(ServerMonitorService::class);

        return $resolved instanceof ServerMonitorService ? $resolved : new ServerMonitorService();
    }
}
