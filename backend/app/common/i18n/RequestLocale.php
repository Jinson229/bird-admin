<?php

declare(strict_types=1);

namespace app\common\i18n;

use Webman\Config;
use Webman\Context;
use Webman\Http\Request;

/**
 * 请求级语言上下文管理工具：
 * 仅将协商后的内部语言标识绑定于 Webman\Context 当前请求生命周期，
 * 请求结束后由框架自动销毁，确保 Workerman 常驻内存下跨请求零状态污染。
 */
final class RequestLocale
{
    public const string ACCEPT_HEADER = 'Accept-Language';

    public const string CONTENT_HEADER = 'Content-Language';

    public const string CONTEXT_KEY = 'bird.locale';

    public const string LOCALE_ZH_CN = 'zh_CN';

    public const string LOCALE_EN = 'en';

    public const string HTTP_TAG_ZH_CN = 'zh-CN';

    public const string HTTP_TAG_EN_US = 'en-US';

    /** @var list<string> */
    public const array SUPPORTED_LOCALES = [
        self::LOCALE_ZH_CN,
        self::LOCALE_EN,
    ];

    private const string TAG_PATTERN = '/^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/';

    /**
     * @return list<string>
     */
    public static function supported(): array
    {
        return self::SUPPORTED_LOCALES;
    }

    /**
     * 返回系统配置的默认内部语言标识（未配置或非法时回退 zh_CN）。
     */
    public static function defaultLocale(): string
    {
        $configured = Config::get('translation.locale', self::LOCALE_ZH_CN);
        if (is_string($configured)) {
            $normalized = self::normalize($configured);
            if ($normalized !== null) {
                return $normalized;
            }
        }

        return self::LOCALE_ZH_CN;
    }

    /**
     * 将单个语言标签（如 zh-CN / zh_CN / zh / en-US / en-GB）归一化为受支持的内部语言标识；
     * 含非法字符或不受支持的标签返回 null。
     */
    public static function normalize(?string $raw): ?string
    {
        if ($raw === null) {
            return null;
        }

        $trimmed = trim($raw);
        if ($trimmed === '' || strlen($trimmed) > 35 || preg_match(self::TAG_PATTERN, $trimmed) !== 1) {
            return null;
        }

        $normalized = strtolower(str_replace('_', '-', $trimmed));
        $primary = explode('-', $normalized, 2)[0];

        if ($primary === 'zh') {
            return self::LOCALE_ZH_CN;
        }

        if ($primary === 'en') {
            return self::LOCALE_EN;
        }

        return null;
    }

    /**
     * 按 RFC 9110 Accept-Language 权重降序协商受支持语言；
     * 同权重保持声明先后顺序，忽略 q=0 与非法项，未命中安全回退默认语言。
     */
    public static function parseAcceptLanguage(?string $header): string
    {
        if ($header === null || trim($header) === '') {
            return self::defaultLocale();
        }

        $bestLocale = null;
        $bestQuality = -1.0;

        foreach (explode(',', $header) as $segment) {
            $segment = trim($segment);
            if ($segment === '') {
                continue;
            }

            $parts = explode(';', $segment);
            $tag = trim($parts[0]);
            if ($tag === '' || $tag === '*') {
                continue;
            }

            $quality = 1.0;
            $validQuality = true;
            $partCount = count($parts);
            for ($i = 1; $i < $partCount; $i++) {
                $param = trim($parts[$i]);
                if ($param === '') {
                    continue;
                }
                if (preg_match('/^q\s*=\s*(1(?:\.0{1,3})?|0(?:\.\d{1,3})?)$/i', $param, $matches) === 1) {
                    $quality = (float) $matches[1];
                    break;
                }
                if (stripos($param, 'q=') === 0 || stripos($param, 'q ') === 0) {
                    $validQuality = false;
                    break;
                }
            }

            if (!$validQuality || $quality <= 0.0) {
                continue;
            }

            $candidate = self::normalize($tag);
            if ($candidate === null) {
                continue;
            }

            if ($quality > $bestQuality) {
                $bestQuality = $quality;
                $bestLocale = $candidate;
            }
        }

        return $bestLocale ?? self::defaultLocale();
    }

    /**
     * 解析请求头 Accept-Language 并绑定到当前请求上下文。
     */
    public static function resolveFromRequest(Request $request): string
    {
        $rawHeader = $request->header(self::ACCEPT_HEADER);
        $locale = self::parseAcceptLanguage(is_string($rawHeader) ? $rawHeader : null);

        return self::bind($locale);
    }

    /**
     * 优先复用当前请求已绑定的语言，未绑定时从请求头解析并绑定（供异常处理器兜底）。
     */
    public static function ensureFromRequest(Request $request): string
    {
        $bound = self::currentBound();
        if ($bound !== null) {
            return $bound;
        }

        return self::resolveFromRequest($request);
    }

    /**
     * 显式绑定当前请求上下文语言（非法值自动回退默认语言）。
     */
    public static function bind(string $locale): string
    {
        $normalized = self::normalize($locale) ?? self::defaultLocale();
        Context::set(self::CONTEXT_KEY, $normalized);

        return $normalized;
    }

    /**
     * 显式清理当前上下文绑定的语言（供测试隔离或重置使用）。
     */
    public static function clear(): void
    {
        Context::set(self::CONTEXT_KEY, null);
    }

    /**
     * 读取当前请求上下文语言；无请求上下文（如 CLI / 单元测试）时返回默认语言。
     */
    public static function current(): string
    {
        return self::currentBound() ?? self::defaultLocale();
    }

    /**
     * 返回当前上下文已显式绑定的语言，未绑定时返回 null。
     */
    public static function currentBound(): ?string
    {
        $value = Context::get(self::CONTEXT_KEY);
        if (!is_string($value) || $value === '') {
            return null;
        }

        return in_array($value, self::SUPPORTED_LOCALES, true) ? $value : null;
    }

    /**
     * 将内部语言标识映射为对外 HTTP Content-Language BCP-47 标签。
     */
    public static function toHttpTag(string $locale): string
    {
        $normalized = self::normalize($locale) ?? self::defaultLocale();

        return $normalized === self::LOCALE_EN ? self::HTTP_TAG_EN_US : self::HTTP_TAG_ZH_CN;
    }
}
