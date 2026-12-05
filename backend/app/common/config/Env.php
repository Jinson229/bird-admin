<?php

declare(strict_types=1);

namespace app\common\config;

use Dotenv\Dotenv;
use Dotenv\Repository\Adapter\PutenvAdapter;
use Dotenv\Repository\RepositoryBuilder;

/**
 * 环境变量加载与强类型读取工具，统一管理数据库、Redis 及安全配置入口。
 */
final class Env
{
    /**
     * 以不可变模式加载 .env，优先保留宿主进程/容器已注入的环境变量。
     */
    public static function load(string $basePath): void
    {
        if (!is_file($basePath . DIRECTORY_SEPARATOR . '.env')) {
            return;
        }

        $repository = RepositoryBuilder::createWithNoAdapters()
            ->addAdapter(PutenvAdapter::class)
            ->immutable()
            ->make();

        Dotenv::create($repository, $basePath)->safeLoad();
    }

    public static function get(string $key, ?string $default = null): ?string
    {
        $value = getenv($key);
        if ($value === false) {
            return $default;
        }

        return $value;
    }

    public static function string(string $key, string $default = ''): string
    {
        $value = self::get($key);
        if ($value === null || $value === '') {
            return $default;
        }

        return $value;
    }

    public static function int(string $key, int $default = 0): int
    {
        $value = self::get($key);
        if ($value === null || $value === '') {
            return $default;
        }

        $filtered = filter_var($value, FILTER_VALIDATE_INT);
        if ($filtered === false) {
            return $default;
        }

        return $filtered;
    }

    public static function bool(string $key, bool $default = false): bool
    {
        $value = self::get($key);
        if ($value === null || $value === '') {
            return $default;
        }

        $normalized = strtolower(trim($value));

        return match ($normalized) {
            '1', 'true', 'yes', 'on' => true,
            '0', 'false', 'no', 'off' => false,
            default => $default,
        };
    }

    /**
     * @return list<string>
     */
    public static function list(string $key): array
    {
        $value = self::get($key);
        if ($value === null || trim($value) === '') {
            return [];
        }

        $items = [];
        foreach (explode(',', $value) as $part) {
            $trimmed = trim($part);
            if ($trimmed !== '') {
                $items[] = $trimmed;
            }
        }

        return $items;
    }
}
