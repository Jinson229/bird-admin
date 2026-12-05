<?php

declare(strict_types=1);

namespace app\common\http;

use DateTimeImmutable;
use DateTimeZone;
use support\Response;
use Webman\Http\Request;

/**
 * 显式公开健康检查探针控制器（GET /api/v1/health）。
 */
final class HealthController
{
    public function check(Request $request): Response
    {
        return JsonResponder::success([
            'status' => 'ok',
            'timestamp' => new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)),
        ]);
    }
}
