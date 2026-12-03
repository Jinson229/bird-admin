<?php

declare(strict_types=1);

namespace app\common\http;

use DateTimeImmutable;
use DateTimeZone;
use support\Response;
use Webman\Http\Request;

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
