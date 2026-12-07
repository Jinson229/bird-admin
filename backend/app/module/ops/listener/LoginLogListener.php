<?php

declare(strict_types=1);

namespace app\module\ops\listener;

use app\common\http\JsonSerializer;
use app\module\ops\table\LoginLogTable;
use app\module\system\api\UserApi;
use app\module\system\event\AdminLoggedOutEvent;
use app\module\system\event\AdminLoginFailedEvent;
use app\module\system\event\AdminLoginSucceededEvent;
use DateTimeImmutable;
use DateTimeZone;
use support\Container;
use support\Log;
use Throwable;
use Webman\Config;

/**
 * 认证登录/失败/登出事件监听器（DI 无状态单例，按 ops -> system 单向依赖订阅）。
 * 全程非阻断异常隔离：落库失败允许丢弃该条审计记录，仅记录白名单安全告警字段，绝不影响主认证响应。
 */
final class LoginLogListener
{
    private ?UserApi $userApi;

    /** @var (callable(string, array<string, mixed>): void)|null */
    private $errorLogger;

    /**
     * @param (callable(string, array<string, mixed>): void)|null $errorLogger
     */
    public function __construct(?UserApi $userApi = null, ?callable $errorLogger = null)
    {
        $this->userApi = $userApi;
        $this->errorLogger = $errorLogger;
    }

    public function onLoginSucceeded(AdminLoginSucceededEvent $event): void
    {
        $this->safeInsert([
            LoginLogTable::COL_USER_ID => $event->userId(),
            LoginLogTable::COL_USERNAME => mb_strcut(strtolower(trim($event->username())), 0, 64, 'UTF-8'),
            LoginLogTable::COL_ACTION => 'login',
            LoginLogTable::COL_STATUS => 1,
            LoginLogTable::COL_REASON => '',
            LoginLogTable::COL_CLIENT_IP => mb_strcut($event->clientIp(), 0, 45, 'UTF-8'),
            LoginLogTable::COL_USER_AGENT => mb_strcut($event->userAgent(), 0, 512, 'UTF-8'),
            LoginLogTable::COL_REQUEST_ID => self::normalizeRequestId($event->requestId()),
            LoginLogTable::COL_CREATED_AT => self::normalizeCreatedAt($event->occurredAt()),
        ], AdminLoginSucceededEvent::class);
    }

    public function onLoginFailed(AdminLoginFailedEvent $event): void
    {
        $this->safeInsert([
            LoginLogTable::COL_USER_ID => null,
            LoginLogTable::COL_USERNAME => mb_strcut(strtolower(trim($event->username())), 0, 64, 'UTF-8'),
            LoginLogTable::COL_ACTION => 'login',
            LoginLogTable::COL_STATUS => 0,
            LoginLogTable::COL_REASON => mb_strcut(trim($event->reason()), 0, 64, 'UTF-8'),
            LoginLogTable::COL_CLIENT_IP => mb_strcut($event->clientIp(), 0, 45, 'UTF-8'),
            LoginLogTable::COL_USER_AGENT => mb_strcut($event->userAgent(), 0, 512, 'UTF-8'),
            LoginLogTable::COL_REQUEST_ID => self::normalizeRequestId($event->requestId()),
            LoginLogTable::COL_CREATED_AT => self::normalizeCreatedAt($event->occurredAt()),
        ], AdminLoginFailedEvent::class);
    }

    public function onLoggedOut(AdminLoggedOutEvent $event): void
    {
        // 优先直接使用事件已携带的用户名快照，避免冗余查库或在用户已删除时丢失已知用户名
        $username = strtolower(trim($event->username()));
        $userId = $event->userId();
        if ($username === '' && $userId > 0) {
            try {
                $users = $this->resolveUserApi()->findByIds([$userId]);
                if (isset($users[$userId])) {
                    $username = $users[$userId]['username'];
                }
            } catch (Throwable) {
                // 补齐快照失败不阻断登出日志写入
            }
        }

        $this->safeInsert([
            LoginLogTable::COL_USER_ID => $userId,
            LoginLogTable::COL_USERNAME => mb_strcut($username, 0, 64, 'UTF-8'),
            LoginLogTable::COL_ACTION => 'logout',
            LoginLogTable::COL_STATUS => 1,
            LoginLogTable::COL_REASON => '',
            LoginLogTable::COL_CLIENT_IP => mb_strcut($event->clientIp(), 0, 45, 'UTF-8'),
            LoginLogTable::COL_USER_AGENT => mb_strcut($event->userAgent(), 0, 512, 'UTF-8'),
            LoginLogTable::COL_REQUEST_ID => self::normalizeRequestId($event->requestId()),
            LoginLogTable::COL_CREATED_AT => self::normalizeCreatedAt($event->occurredAt()),
        ], AdminLoggedOutEvent::class);
    }

    /**
     * @param array<string, mixed> $row
     */
    private function safeInsert(array $row, string $eventClass): void
    {
        try {
            LoginLogTable::insert($row);
        } catch (Throwable $e) {
            $this->logSafeFailure($eventClass, $row, $e);
        }
    }

    /**
     * @param array<string, mixed> $row
     */
    private function logSafeFailure(string $eventClass, array $row, Throwable $e): void
    {
        try {
            $isLogout = ($row[LoginLogTable::COL_ACTION] ?? '') === 'logout';
            // 严禁记录原始 $e->getMessage()（可能含 SQL/绑定参数/敏感内容），仅记录统一安全白名单字段与固定错误分类
            $safeContext = [
                'event' => $eventClass,
                'request_id' => $row[LoginLogTable::COL_REQUEST_ID] ?? null,
                'user_id' => $row[LoginLogTable::COL_USER_ID] ?? null,
                'method' => 'POST',
                'path' => $isLogout ? '/api/v1/auth/logout' : '/api/v1/auth/login',
                'route_name' => $isLogout ? 'system.auth.logout' : 'system.auth.login',
                'exception_class' => $e::class,
                'error_category' => 'audit_persistence_error',
            ];

            if ($this->errorLogger !== null) {
                ($this->errorLogger)('Login audit log insert failed.', $safeContext);

                return;
            }

            if (Config::get('log.default') !== null) {
                Log::error('Login audit log insert failed.', $safeContext);
            }
        } catch (Throwable) {
            // 错误日志自身异常也隔离吸收
        }
    }

    private static function normalizeRequestId(?string $requestId): ?string
    {
        if ($requestId === null) {
            return null;
        }
        $trimmed = trim($requestId);

        return $trimmed === '' ? null : mb_strcut($trimmed, 0, 64, 'UTF-8');
    }

    private static function normalizeCreatedAt(string $raw): string
    {
        $targetTz = new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE);
        try {
            $dt = new DateTimeImmutable($raw, $targetTz);

            return $dt->setTimezone($targetTz)->format('Y-m-d H:i:s');
        } catch (Throwable) {
            return LoginLogTable::nowDateTime();
        }
    }

    private function resolveUserApi(): UserApi
    {
        if ($this->userApi !== null) {
            return $this->userApi;
        }

        $resolved = Container::get(UserApi::class);

        return $resolved instanceof UserApi ? $resolved : new UserApi();
    }
}
