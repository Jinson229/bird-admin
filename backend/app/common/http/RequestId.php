<?php

declare(strict_types=1);

namespace app\common\http;

use Webman\Context;
use Webman\Http\Request;

/**
 * 请求链路标识（X-Request-Id）管理工具：透传合法请求头或自动生成，并仅绑定于当前请求上下文。
 */
final class RequestId
{
    public const string HEADER = 'X-Request-Id';

    public const string CONTEXT_KEY = 'bird.request_id';

    private const string PATTERN = '/^[A-Za-z0-9._-]{8,64}$/';

    public static function resolve(Request $request): string
    {
        $existing = self::current();
        if ($existing !== null) {
            return $existing;
        }

        $incoming = $request->header(self::HEADER);
        if (is_string($incoming)) {
            $trimmed = trim($incoming);
            if ($trimmed !== '' && preg_match(self::PATTERN, $trimmed) === 1) {
                self::set($trimmed);

                return $trimmed;
            }
        }

        $generated = bin2hex(random_bytes(16));
        self::set($generated);

        return $generated;
    }

    public static function current(): ?string
    {
        $value = Context::get(self::CONTEXT_KEY);

        return is_string($value) && $value !== '' ? $value : null;
    }

    public static function set(string $requestId): void
    {
        Context::set(self::CONTEXT_KEY, $requestId);
    }
}
