<?php

declare(strict_types=1);

namespace Tests\Support;

use Closure;
use Illuminate\Redis\Connections\Connection;
use RuntimeException;

/**
 * 离线单元测试用内存 Redis 连接：直接继承框架原生 Illuminate\Redis\Connections\Connection
 * 并仅覆写 command()，省去自定义客户端抽象接口，支持虚拟时钟 TTL、ZSET 与原子限流模拟。
 */
final class InMemoryRedisConnection extends Connection
{
    public int $now;

    /** @var array<string, string> */
    private array $strings = [];

    /** @var array<string, array<string, float>> */
    private array $zsets = [];

    /** @var array<string, int> key => expireAtUnix */
    private array $expires = [];

    /** @var list<string> */
    public array $failingOperations = [];

    public bool $failAll = false;

    /** @var (callable(string, array<int, mixed>): void)|null */
    public $beforeCommandHook = null;

    public function __construct(?int $initialNow = null)
    {
        $this->now = $initialNow ?? 1764806400;
    }

    public function advanceSeconds(int $seconds): void
    {
        $this->now += $seconds;
    }

    /**
     * @param array<int, mixed> $parameters
     */
    public function command($method, array $parameters = []): mixed
    {
        $cmd = strtolower((string) $method);
        if ($this->beforeCommandHook !== null) {
            ($this->beforeCommandHook)($cmd, $parameters);
        }
        if ($this->failAll || in_array($cmd, $this->failingOperations, true)) {
            throw new RuntimeException('Simulated Redis failure on ' . $cmd);
        }

        return match ($cmd) {
            'get' => $this->handleGet((string) $parameters[0]),
            'setex' => $this->handleSetEx((string) $parameters[0], (int) $parameters[1], (string) $parameters[2]),
            'del' => $this->handleDel($parameters[0]),
            'exists' => $this->handleExists((string) $parameters[0]),
            'ttl' => $this->handleTtl((string) $parameters[0]),
            'expire' => $this->handleExpire((string) $parameters[0], (int) $parameters[1]),
            'zadd' => $this->handleZAdd((string) $parameters[0], (float) $parameters[1], (string) $parameters[2]),
            'zrem' => $this->handleZRem((string) $parameters[0], (string) $parameters[1]),
            'zremrangebyscore' => $this->handleZRemRangeByScore((string) $parameters[0], (string) $parameters[1], (string) $parameters[2]),
            'zrange' => $this->handleZRange((string) $parameters[0], (int) $parameters[1], (int) $parameters[2]),
            'eval' => $this->handleEval($parameters[1]),
            default => throw new RuntimeException('Unsupported command in InMemoryRedisConnection: ' . $cmd),
        };
    }

    public function createSubscription($channels, Closure $callback, $method = 'subscribe'): void
    {
        throw new RuntimeException('Subscriptions are not supported in InMemoryRedisConnection.');
    }

    private function handleGet(string $key): ?string
    {
        $this->purgeIfExpired($key);

        return $this->strings[$key] ?? null;
    }

    private function handleSetEx(string $key, int $ttl, string $value): bool
    {
        unset($this->zsets[$key]);
        $this->strings[$key] = $value;
        $this->expires[$key] = $this->now + $ttl;

        return true;
    }

    private function handleDel(mixed $keysArg): int
    {
        $keys = is_array($keysArg) ? $keysArg : [$keysArg];
        $deleted = 0;
        foreach ($keys as $key) {
            $k = (string) $key;
            $existed = array_key_exists($k, $this->strings) || array_key_exists($k, $this->zsets);
            unset($this->strings[$k], $this->zsets[$k], $this->expires[$k]);
            if ($existed) {
                $deleted++;
            }
        }

        return $deleted;
    }

    private function handleExists(string $key): int
    {
        $this->purgeIfExpired($key);

        return (array_key_exists($key, $this->strings) || array_key_exists($key, $this->zsets)) ? 1 : 0;
    }

    private function handleTtl(string $key): int
    {
        $this->purgeIfExpired($key);

        if (!array_key_exists($key, $this->strings) && !array_key_exists($key, $this->zsets)) {
            return -2;
        }

        if (!isset($this->expires[$key])) {
            return -1;
        }

        return max(0, $this->expires[$key] - $this->now);
    }

    private function handleExpire(string $key, int $ttl): bool
    {
        $this->purgeIfExpired($key);

        if (!array_key_exists($key, $this->strings) && !array_key_exists($key, $this->zsets)) {
            return false;
        }

        $this->expires[$key] = $this->now + $ttl;

        return true;
    }

    private function handleZAdd(string $key, float $score, string $member): int
    {
        $this->purgeIfExpired($key);
        unset($this->strings[$key]);

        $isNew = !isset($this->zsets[$key][$member]);
        $this->zsets[$key][$member] = $score;

        return $isNew ? 1 : 0;
    }

    private function handleZRem(string $key, string $member): int
    {
        $this->purgeIfExpired($key);
        if (!isset($this->zsets[$key][$member])) {
            return 0;
        }

        unset($this->zsets[$key][$member]);
        if ($this->zsets[$key] === []) {
            unset($this->zsets[$key], $this->expires[$key]);
        }

        return 1;
    }

    private function handleZRemRangeByScore(string $key, string $min, string $max): int
    {
        $this->purgeIfExpired($key);
        if (!isset($this->zsets[$key])) {
            return 0;
        }

        $minVal = $min === '-inf' ? -INF : (float) $min;
        $maxVal = $max === '+inf' ? INF : (float) $max;
        $removed = 0;

        foreach ($this->zsets[$key] as $member => $score) {
            if ($score >= $minVal && $score <= $maxVal) {
                unset($this->zsets[$key][$member]);
                $removed++;
            }
        }

        if ($this->zsets[$key] === []) {
            unset($this->zsets[$key], $this->expires[$key]);
        }

        return $removed;
    }

    /**
     * @return list<string>
     */
    private function handleZRange(string $key, int $start, int $stop): array
    {
        $this->purgeIfExpired($key);
        if (!isset($this->zsets[$key])) {
            return [];
        }

        $items = $this->zsets[$key];
        asort($items, SORT_NUMERIC);
        $members = array_keys($items);
        $len = count($members);
        $end = $stop < 0 ? $len + $stop : $stop;

        if ($start > $end || $start >= $len) {
            return [];
        }

        return array_values(array_slice($members, max(0, $start), $end - max(0, $start) + 1));
    }

    /**
     * @param mixed $args
     */
    private function handleEval(mixed $args): int
    {
        /** @var list<mixed> $all */
        $all = is_array($args) ? $args : [];
        $failKey = (string) ($all[0] ?? '');
        $lockKey = (string) ($all[1] ?? '');
        $windowTtl = (int) ($all[2] ?? 900);
        $lockTtl = (int) ($all[3] ?? 900);
        $maxAttempts = (int) ($all[4] ?? 5);

        $this->purgeIfExpired($failKey);
        $count = (int) ($this->strings[$failKey] ?? '0') + 1;
        $this->strings[$failKey] = (string) $count;
        if ($count === 1) {
            $this->expires[$failKey] = $this->now + $windowTtl;
        }

        if ($count >= $maxAttempts) {
            $this->strings[$lockKey] = '1';
            $this->expires[$lockKey] = $this->now + $lockTtl;
            unset($this->strings[$failKey], $this->expires[$failKey]);
        }

        return $count;
    }

    private function purgeIfExpired(string $key): void
    {
        if (isset($this->expires[$key]) && $this->expires[$key] <= $this->now) {
            unset($this->strings[$key], $this->zsets[$key], $this->expires[$key]);
        }
    }
}
