<?php

declare(strict_types=1);

namespace app\module\ops\listener;

use app\common\event\HttpOperationCompletedEvent;
use app\module\ops\table\OperationLogTable;
use app\module\system\api\UserApi;
use support\Container;
use support\Log;
use Throwable;
use Webman\Config;

/**
 * 全站 HTTP 操作审计事件监听器（DI 无状态单例，按 ops -> common / ops -> system 单向依赖订阅）。
 * 在主业务事务已结束之后执行独立单行插入；落库失败允许丢弃并仅记录白名单安全字段告警日志，绝不阻断业务响应。
 */
final class OperationLogListener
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

    public function onOperationCompleted(HttpOperationCompletedEvent $event): void
    {
        $username = trim($event->username());
        $userId = $event->userId();
        if ($username === '' && $userId !== null && $userId > 0) {
            try {
                $users = $this->resolveUserApi()->findByIds([$userId]);
                if (isset($users[$userId])) {
                    $username = $users[$userId]['username'];
                }
            } catch (Throwable) {
                // 补齐操作人快照失败不阻断审计落库
            }
        }

        try {
            OperationLogTable::insert([
                OperationLogTable::COL_USER_ID => $userId,
                OperationLogTable::COL_USERNAME => mb_strcut($username, 0, 64, 'UTF-8'),
                OperationLogTable::COL_METHOD => mb_strcut(strtoupper($event->method()), 0, 10, 'UTF-8'),
                OperationLogTable::COL_PATH => mb_strcut($event->path(), 0, 255, 'UTF-8'),
                OperationLogTable::COL_ROUTE_NAME => $event->routeName() !== null ? mb_strcut($event->routeName(), 0, 128, 'UTF-8') : null,
                OperationLogTable::COL_PERMISSION_CODE => $event->permissionCode() !== null ? mb_strcut($event->permissionCode(), 0, 128, 'UTF-8') : null,
                OperationLogTable::COL_ACTION_LABEL => mb_strcut($event->actionLabel(), 0, 64, 'UTF-8'),
                OperationLogTable::COL_REQUEST_QUERY => $event->requestQuery(),
                OperationLogTable::COL_REQUEST_BODY => $event->requestBody(),
                OperationLogTable::COL_HTTP_STATUS => $event->httpStatus(),
                OperationLogTable::COL_RESPONSE_CODE => $event->responseCode(),
                OperationLogTable::COL_ERROR_MESSAGE => mb_strcut($event->errorMessage(), 0, 255, 'UTF-8'),
                OperationLogTable::COL_DURATION_MS => $event->durationMs(),
                OperationLogTable::COL_CLIENT_IP => mb_strcut($event->clientIp(), 0, 45, 'UTF-8'),
                OperationLogTable::COL_USER_AGENT => mb_strcut($event->userAgent(), 0, 512, 'UTF-8'),
                OperationLogTable::COL_REQUEST_ID => $event->requestId() !== null ? mb_strcut($event->requestId(), 0, 64, 'UTF-8') : null,
                OperationLogTable::COL_CREATED_AT => $event->createdAt(),
            ]);
        } catch (Throwable $e) {
            $this->logSafeFailure($event, $e);
        }
    }

    private function logSafeFailure(HttpOperationCompletedEvent $event, Throwable $e): void
    {
        try {
            // 严禁记录原始 $e->getMessage()（如 QueryException 含 SQL/绑定参数），仅记录白名单字段与预定义安全分类
            $safeContext = [
                'event' => HttpOperationCompletedEvent::class,
                'request_id' => $event->requestId(),
                'user_id' => $event->userId(),
                'method' => $event->method(),
                'path' => $event->path(),
                'route_name' => $event->routeName(),
                'exception_class' => $e::class,
                'error_category' => 'audit_persistence_error',
            ];

            if ($this->errorLogger !== null) {
                ($this->errorLogger)('Operation audit log insert failed.', $safeContext);

                return;
            }

            if (Config::get('log.default') !== null) {
                Log::error('Operation audit log insert failed.', $safeContext);
            }
        } catch (Throwable) {
            // 错误日志自身异常也隔离吸收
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
