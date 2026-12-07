<?php

declare(strict_types=1);

namespace app\module\ops\service;

use app\common\config\Env;
use app\common\database\BaseTable;
use app\common\http\JsonSerializer;
use app\common\runtime\WorkerClock;
use app\module\ops\table\LoginLogTable;
use DateTimeImmutable;
use DateTimeZone;
use mysqli;
use mysqli_result;
use Redis as PhpRedisClient;
use RuntimeException;
use support\Redis;
use Throwable;
use Webman\Config;
use Webman\Context;

/**
 * 只读服务运行态监控服务：
 * - 明确区分当前处理请求的 Worker 进程指标（runtime，启动时间取自 WorkerClock 引导时钟）与宿主机分区磁盘指标（disk）；
 * - 认证与授权通过后对 MySQL/Redis 执行基于单一截止时间（单依赖 <= 1000ms、总预算 <= 2500ms）的可中止探活：
 *   MySQL 走 mysqli 非阻塞 MYSQLI_ASYNC + mysqli_poll 精确微秒级剩余时间中止；
 *   Redis 每步（connect/auth/select/ping/info）动态收窄 OPT_READ_TIMEOUT 剩余秒数硬中止；
 * - 单依赖故障隔离降级返回 status="error"，绝不暴露密码、DSN、配置路径或异常堆栈。
 *
 * @phpstan-type DependencyProbeResult array{status: 'ok'|'error', latency_ms: int|null, version: string|null}
 * @phpstan-type MysqlProbeConfig array{host: string, port: int, database: string, username: string, password: string}
 * @phpstan-type RedisProbeConfig array{host: string, port: int, password: string, database: int}
 */
final class ServerMonitorService
{
    public const int PROBE_TIMEOUT_MS = 1000;

    public const int TOTAL_PROBE_BUDGET_MS = 2500;

    private ?int $workerStartedAtNs;

    private string $diskPath;

    /** @var (callable(): string)|null */
    private $mysqlProbe;

    /** @var (callable(): string)|null */
    private $redisProbe;

    private int $probeTimeoutMs;

    private int $totalProbeBudgetMs;

    /** @var MysqlProbeConfig|null */
    private ?array $mysqlProbeConfig;

    /** @var RedisProbeConfig|null */
    private ?array $redisProbeConfig;

    /**
     * @param (callable(): string)|null $mysqlProbe 可选注入探针（返回版本号或抛异常），供单元测试验证故障降级
     * @param (callable(): string)|null $redisProbe 可选注入探针（返回版本号或抛异常），供单元测试验证故障降级
     * @param MysqlProbeConfig|null $mysqlProbeConfig 可选注入 MySQL 探活端点配置（用于受控 TCP 延迟测试）
     * @param RedisProbeConfig|null $redisProbeConfig 可选注入 Redis 探活端点配置（用于受控 TCP 延迟测试）
     */
    public function __construct(
        ?int $workerStartedAtNs = null,
        ?string $diskPath = null,
        ?callable $mysqlProbe = null,
        ?callable $redisProbe = null,
        int $probeTimeoutMs = self::PROBE_TIMEOUT_MS,
        int $totalProbeBudgetMs = self::TOTAL_PROBE_BUDGET_MS,
        ?array $mysqlProbeConfig = null,
        ?array $redisProbeConfig = null,
    ) {
        $this->workerStartedAtNs = $workerStartedAtNs;
        $this->diskPath = $diskPath ?? dirname(__DIR__, 4);
        $this->mysqlProbe = $mysqlProbe;
        $this->redisProbe = $redisProbe;
        $this->probeTimeoutMs = max(50, $probeTimeoutMs);
        $this->totalProbeBudgetMs = max($this->probeTimeoutMs, $totalProbeBudgetMs);
        $this->mysqlProbeConfig = $mysqlProbeConfig;
        $this->redisProbeConfig = $redisProbeConfig;
    }

    /**
     * 采集当前 Worker 运行态、宿主机磁盘容量与 MySQL/Redis 限时探活结果。
     *
     * @return array{
     *     runtime: array{
     *         php_version: string,
     *         sapi: string,
     *         os: string,
     *         timezone: string,
     *         server_time: string,
     *         worker_memory_bytes: int,
     *         worker_peak_memory_bytes: int,
     *         memory_limit: string,
     *         worker_uptime_seconds: int
     *     },
     *     disk: array{
     *         total_bytes: int|null,
     *         free_bytes: int|null,
     *         used_bytes: int|null,
     *         usage_percent: float|null
     *     },
     *     dependencies: array{
     *         mysql: DependencyProbeResult,
     *         redis: DependencyProbeResult
     *     }
     * }
     */
    public function inspect(): array
    {
        $bootedAtNs = $this->workerStartedAtNs ?? WorkerClock::bootedAtNs();
        $uptimeSeconds = max(0, (int) floor((hrtime(true) - $bootedAtNs) / 1_000_000_000));
        $serverTime = (new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)))
            ->format(DateTimeImmutable::ATOM);
        $memoryLimit = ini_get('memory_limit');

        $overallDeadlineNs = hrtime(true) + ($this->totalProbeBudgetMs * 1_000_000);
        $mysqlResult = $this->probeMySql($overallDeadlineNs);
        $redisResult = $this->probeRedis($overallDeadlineNs);

        return [
            'runtime' => [
                'php_version' => PHP_VERSION,
                'sapi' => PHP_SAPI,
                'os' => PHP_OS_FAMILY,
                'timezone' => JsonSerializer::DEFAULT_TIMEZONE,
                'server_time' => $serverTime,
                'worker_memory_bytes' => memory_get_usage(true),
                'worker_peak_memory_bytes' => memory_get_peak_usage(true),
                'memory_limit' => $memoryLimit,
                'worker_uptime_seconds' => $uptimeSeconds,
            ],
            'disk' => $this->collectDiskMetrics(),
            'dependencies' => [
                'mysql' => $mysqlResult,
                'redis' => $redisResult,
            ],
        ];
    }

    /**
     * @return array{total_bytes: int|null, free_bytes: int|null, used_bytes: int|null, usage_percent: float|null}
     */
    private function collectDiskMetrics(): array
    {
        if ($this->diskPath === '' || !is_dir($this->diskPath)) {
            return [
                'total_bytes' => null,
                'free_bytes' => null,
                'used_bytes' => null,
                'usage_percent' => null,
            ];
        }

        $total = @disk_total_space($this->diskPath);
        $free = @disk_free_space($this->diskPath);
        if (!is_float($total) || !is_float($free) || $total <= 0.0 || $free < 0.0) {
            return [
                'total_bytes' => null,
                'free_bytes' => null,
                'used_bytes' => null,
                'usage_percent' => null,
            ];
        }

        $totalInt = (int) round($total);
        $freeInt = (int) round(min($free, $total));
        $usedInt = max(0, $totalInt - $freeInt);
        $usagePercent = $totalInt > 0 ? round(($usedInt / $totalInt) * 100, 1) : null;

        return [
            'total_bytes' => $totalInt,
            'free_bytes' => $freeInt,
            'used_bytes' => $usedInt,
            'usage_percent' => $usagePercent,
        ];
    }

    /**
     * 基于单一截止时间限时探活 MySQL（受单探针预算与总体预算双重约束），异常隔离不泄堆栈与凭据。
     *
     * @return DependencyProbeResult
     */
    private function probeMySql(int $overallDeadlineNs): array
    {
        $startedNs = hrtime(true);
        $deadlineNs = min($overallDeadlineNs, $startedNs + ($this->probeTimeoutMs * 1_000_000));
        if ($deadlineNs <= $startedNs) {
            return ['status' => 'error', 'latency_ms' => null, 'version' => null];
        }

        try {
            if ($this->mysqlProbe !== null) {
                $version = trim(($this->mysqlProbe)());
            } elseif (
                $this->mysqlProbeConfig === null
                && Context::get(BaseTable::CONNECTION_OVERRIDE_PREFIX . LoginLogTable::CONNECTION) !== null
            ) {
                $budgetMs = max(1, (int) floor(($deadlineNs - hrtime(true)) / 1_000_000));
                $row = LoginLogTable::connection()->selectOne(
                    'SELECT /*+ MAX_EXECUTION_TIME(' . $budgetMs . ') */ VERSION() AS version'
                );
                $version = self::extractVersionFromRow($row);
            } else {
                $version = $this->probeMySqlWithDeadline($deadlineNs);
            }

            if (hrtime(true) > $deadlineNs) {
                return ['status' => 'error', 'latency_ms' => null, 'version' => null];
            }

            $latencyMs = max(0, (int) round((hrtime(true) - $startedNs) / 1_000_000));

            return [
                'status' => 'ok',
                'latency_ms' => $latencyMs,
                'version' => $version !== '' ? $version : null,
            ];
        } catch (Throwable) {
            return [
                'status' => 'error',
                'latency_ms' => null,
                'version' => null,
            ];
        }
    }

    /**
     * 基于单一截止时间限时探活 Redis（每步收窄剩余读超时），异常隔离不泄凭据。
     *
     * @return DependencyProbeResult
     */
    private function probeRedis(int $overallDeadlineNs): array
    {
        $startedNs = hrtime(true);
        $deadlineNs = min($overallDeadlineNs, $startedNs + ($this->probeTimeoutMs * 1_000_000));
        if ($deadlineNs <= $startedNs) {
            return ['status' => 'error', 'latency_ms' => null, 'version' => null];
        }

        try {
            if ($this->redisProbe !== null) {
                $version = trim(($this->redisProbe)());
            } elseif (class_exists(PhpRedisClient::class)) {
                $version = $this->probeRedisWithDeadline($deadlineNs);
            } else {
                $conn = Redis::connection();
                $pong = $conn->command('PING');
                $ok = $pong === true || strtoupper((string) $pong) === 'PONG' || strtoupper((string) $pong) === '+PONG';
                if (!$ok) {
                    return ['status' => 'error', 'latency_ms' => null, 'version' => null];
                }
                $version = self::extractRedisVersion($conn->command('INFO', ['server']));
            }

            if (hrtime(true) > $deadlineNs) {
                return ['status' => 'error', 'latency_ms' => null, 'version' => null];
            }

            $latencyMs = max(0, (int) round((hrtime(true) - $startedNs) / 1_000_000));

            return [
                'status' => 'ok',
                'latency_ms' => $latencyMs,
                'version' => $version !== '' ? $version : null,
            ];
        } catch (Throwable) {
            return [
                'status' => 'error',
                'latency_ms' => null,
                'version' => null,
            ];
        }
    }

    /**
     * 使用 mysqli 非阻塞异步查询（MYSQLI_ASYNC + mysqli_poll）按剩余微秒在截止时间硬中止 MySQL 探活。
     */
    private function probeMySqlWithDeadline(int $deadlineNs): string
    {
        $cfg = $this->resolveMysqlProbeConfig();
        if (!class_exists(mysqli::class)) {
            $budgetMs = self::remainingMsOrFail($deadlineNs);
            $row = LoginLogTable::connection()->selectOne(
                'SELECT /*+ MAX_EXECUTION_TIME(' . $budgetMs . ') */ VERSION() AS version'
            );

            return self::extractVersionFromRow($row);
        }

        // 先按精确浮点剩余秒数做 TCP 连通预检，突破 mysqli 整型秒连接超时最小 1s 粒度限制
        $tcpBudgetSec = self::remainingSecondsOrFail($deadlineNs);
        $errno = 0;
        $errstr = '';
        $probeSock = @stream_socket_client(
            sprintf('tcp://%s:%d', $cfg['host'], $cfg['port']),
            $errno,
            $errstr,
            $tcpBudgetSec
        );
        if (!is_resource($probeSock)) {
            throw new RuntimeException('MySQL probe TCP connect failed.');
        }
        fclose($probeSock);

        $connectTimeoutSec = max(1, (int) ceil(self::remainingSecondsOrFail($deadlineNs)));
        $mysqli = mysqli_init();
        if (!$mysqli instanceof mysqli) {
            throw new RuntimeException('Failed to initialize mysqli probe.');
        }

        try {
            $mysqli->options(MYSQLI_OPT_CONNECT_TIMEOUT, $connectTimeoutSec);
            $mysqli->options(MYSQLI_OPT_READ_TIMEOUT, $connectTimeoutSec);
            if (!@$mysqli->real_connect($cfg['host'], $cfg['username'], $cfg['password'], $cfg['database'], $cfg['port'])) {
                throw new RuntimeException('MySQL probe connect failed.');
            }

            $remainingMs = self::remainingMsOrFail($deadlineNs);
            $sql = 'SELECT /*+ MAX_EXECUTION_TIME(' . $remainingMs . ') */ VERSION() AS version';
            if ($mysqli->query($sql, MYSQLI_ASYNC) === false) {
                throw new RuntimeException('MySQL async probe query failed.');
            }

            // 以精确剩余微秒轮询就绪结果，到达截止时间瞬间中断关闭连接
            while (true) {
                $remainingUsec = self::remainingMicrosOrFail($deadlineNs);
                $sec = intdiv($remainingUsec, 1_000_000);
                $usec = $remainingUsec % 1_000_000;

                $links = [$mysqli];
                $errors = [$mysqli];
                $reject = [$mysqli];
                $ready = @mysqli::poll($links, $errors, $reject, $sec, $usec);
                if ($ready === false) {
                    throw new RuntimeException('MySQL probe poll failed.');
                }
                if ($ready === 0) {
                    throw new RuntimeException('MySQL probe deadline exceeded.');
                }
                if ($errors !== [] || $reject !== []) {
                    throw new RuntimeException('MySQL probe socket error.');
                }
                if ($links !== []) {
                    $result = $mysqli->reap_async_query();
                    if (!$result instanceof mysqli_result) {
                        throw new RuntimeException('MySQL probe reap failed.');
                    }
                    try {
                        $row = $result->fetch_assoc();

                        return self::extractVersionFromRow($row);
                    } finally {
                        $result->free();
                    }
                }
            }
        } finally {
            try {
                @$mysqli->close();
            } catch (Throwable) {
            }
        }
    }

    /**
     * 使用独立短超时 PhpRedis 客户端，在 connect / auth / select / ping / info 每一步之前按单一截止时间动态收窄剩余超时。
     */
    private function probeRedisWithDeadline(int $deadlineNs): string
    {
        $cfg = $this->resolveRedisProbeConfig();
        $client = new PhpRedisClient();

        try {
            $connectBudget = self::remainingSecondsOrFail($deadlineNs);
            $connected = @$client->connect($cfg['host'], $cfg['port'], $connectBudget, null, 0, $connectBudget);
            if (!$connected) {
                throw new RuntimeException('Redis probe connect failed.');
            }

            if ($cfg['password'] !== '') {
                $client->setOption(PhpRedisClient::OPT_READ_TIMEOUT, self::remainingSecondsOrFail($deadlineNs));
                if (!$client->auth($cfg['password'])) {
                    throw new RuntimeException('Redis probe auth failed.');
                }
            }

            if ($cfg['database'] > 0) {
                $client->setOption(PhpRedisClient::OPT_READ_TIMEOUT, self::remainingSecondsOrFail($deadlineNs));
                if (!$client->select($cfg['database'])) {
                    throw new RuntimeException('Redis probe select failed.');
                }
            }

            $client->setOption(PhpRedisClient::OPT_READ_TIMEOUT, self::remainingSecondsOrFail($deadlineNs));
            $pong = $client->ping();
            $ok = $pong === true || strtoupper((string) $pong) === 'PONG' || strtoupper((string) $pong) === '+PONG';
            if (!$ok) {
                throw new RuntimeException('Redis probe ping failed.');
            }

            $client->setOption(PhpRedisClient::OPT_READ_TIMEOUT, self::remainingSecondsOrFail($deadlineNs));

            return self::extractRedisVersion($client->info('server'));
        } finally {
            try {
                @$client->close();
            } catch (Throwable) {
            }
        }
    }

    /**
     * @return MysqlProbeConfig
     */
    private function resolveMysqlProbeConfig(): array
    {
        if ($this->mysqlProbeConfig !== null) {
            return $this->mysqlProbeConfig;
        }

        /** @var mixed $dbCfg */
        $dbCfg = Config::get('database.connections.mysql');

        return [
            'host' => is_array($dbCfg) && isset($dbCfg['host']) && is_string($dbCfg['host'])
                ? $dbCfg['host']
                : Env::string('DB_HOST', '127.0.0.1'),
            'port' => is_array($dbCfg) && isset($dbCfg['port']) && is_numeric($dbCfg['port'])
                ? (int) $dbCfg['port']
                : Env::int('DB_PORT', 3306),
            'database' => is_array($dbCfg) && isset($dbCfg['database']) && is_string($dbCfg['database'])
                ? $dbCfg['database']
                : Env::string('DB_DATABASE', ''),
            'username' => is_array($dbCfg) && isset($dbCfg['username']) && is_string($dbCfg['username'])
                ? $dbCfg['username']
                : Env::string('DB_USERNAME', ''),
            'password' => is_array($dbCfg) && isset($dbCfg['password']) && is_string($dbCfg['password'])
                ? $dbCfg['password']
                : (Env::get('DB_PASSWORD', '') ?? ''),
        ];
    }

    /**
     * @return RedisProbeConfig
     */
    private function resolveRedisProbeConfig(): array
    {
        if ($this->redisProbeConfig !== null) {
            return $this->redisProbeConfig;
        }

        /** @var mixed $redisCfg */
        $redisCfg = Config::get('redis.default');

        return [
            'host' => is_array($redisCfg) && isset($redisCfg['host']) && is_string($redisCfg['host'])
                ? $redisCfg['host']
                : Env::string('REDIS_HOST', '127.0.0.1'),
            'port' => is_array($redisCfg) && isset($redisCfg['port']) && is_numeric($redisCfg['port'])
                ? (int) $redisCfg['port']
                : Env::int('REDIS_PORT', 6379),
            'password' => is_array($redisCfg) && isset($redisCfg['password']) && is_string($redisCfg['password'])
                ? $redisCfg['password']
                : (Env::get('REDIS_PASSWORD', '') ?? ''),
            'database' => is_array($redisCfg) && isset($redisCfg['database']) && is_numeric($redisCfg['database'])
                ? (int) $redisCfg['database']
                : Env::int('REDIS_DATABASE', 0),
        ];
    }

    private static function remainingSecondsOrFail(int $deadlineNs): float
    {
        $remainingNs = $deadlineNs - hrtime(true);
        if ($remainingNs <= 5_000_000) {
            throw new RuntimeException('Probe deadline exceeded.');
        }

        return $remainingNs / 1_000_000_000;
    }

    private static function remainingMsOrFail(int $deadlineNs): int
    {
        $remainingNs = $deadlineNs - hrtime(true);
        if ($remainingNs <= 5_000_000) {
            throw new RuntimeException('Probe deadline exceeded.');
        }

        return max(1, (int) floor($remainingNs / 1_000_000));
    }

    private static function remainingMicrosOrFail(int $deadlineNs): int
    {
        $remainingNs = $deadlineNs - hrtime(true);
        if ($remainingNs <= 1_000_000) {
            throw new RuntimeException('Probe deadline exceeded.');
        }

        return max(1_000, (int) floor($remainingNs / 1_000));
    }

    private static function extractVersionFromRow(mixed $row): string
    {
        if (is_object($row) && isset($row->version) && is_string($row->version)) {
            return trim($row->version);
        }
        if (is_array($row) && isset($row['version']) && is_string($row['version'])) {
            return trim($row['version']);
        }

        return '';
    }

    private static function extractRedisVersion(mixed $info): string
    {
        if (is_array($info)) {
            if (isset($info['redis_version']) && is_string($info['redis_version'])) {
                return trim($info['redis_version']);
            }
            if (isset($info['Server']) && is_array($info['Server']) && isset($info['Server']['redis_version']) && is_string($info['Server']['redis_version'])) {
                return trim($info['Server']['redis_version']);
            }
        }

        if (is_string($info) && preg_match('/^redis_version:([^\r\n]+)/m', $info, $matches) === 1) {
            return trim($matches[1]);
        }

        return '';
    }
}
