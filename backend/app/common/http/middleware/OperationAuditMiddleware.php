<?php

declare(strict_types=1);

namespace app\common\http\middleware;

use app\common\audit\AuditLog;
use app\common\auth\AuthContext;
use app\common\event\EventBus;
use app\common\event\HttpOperationCompletedEvent;
use app\common\exception\BusinessException;
use app\common\http\JsonSerializer;
use app\common\http\RequestId;
use app\common\log\SensitiveDataProcessor;
use app\common\module\ModuleRegistry;
use DateTimeImmutable;
use DateTimeZone;
use support\exception\NotFoundException as WebmanSupportNotFoundException;
use support\exception\PageNotFoundException;
use support\Log;
use Throwable;
use Webman\Config;
use Webman\Http\Request;
use Webman\Http\Response;
use Webman\MiddlewareInterface;
use Webman\Route\Route as RouteObject;

/**
 * 基于 PHP 8.5 原生 #[AuditLog] 注解的全程非阻断操作审计中间件（挂载于 AuthMiddleware 与 PermissionMiddleware 之间）。
 * - 对齐真实 Webman App::getCallback() 执行链：优先从返回的 Response 与原生 Response::exception()
 *   提取 200/403/404/405/409/422/500 状态与脱敏错误摘要，同时兼容直接抛异常的测试调用链；
 * - 遵循“方法级 #[AuditLog] > 类级 #[AuditLog] > 写操作默认兜底（GET 默认不记）”优先级，
 *   对请求参数先递归脱敏（含个人敏感字段）再生成严格 <= 8192 字节的合法 JSON 字符串；
 * - 审计准备、编码、事件派发及错误日志写入全程隔离，绝不覆盖或阻断原业务响应。
 */
final class OperationAuditMiddleware implements MiddlewareInterface
{
    public const int MAX_PAYLOAD_BYTES = 8192;

    public const int MAX_STRING_VALUE_BYTES = 1024;

    public const int MAX_USER_AGENT_BYTES = 512;

    public const int MAX_ERROR_MESSAGE_BYTES = 255;

    /** @var list<string> */
    private const array WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

    private ?ModuleRegistry $registry;

    private ?EventBus $eventBus;

    /** @var (callable(string, array<string, mixed>): void)|null */
    private $errorLogger;

    /**
     * @param (callable(string, array<string, mixed>): void)|null $errorLogger 可选注入错误日志器供测试验证隔离
     */
    public function __construct(
        ?ModuleRegistry $registry = null,
        ?EventBus $eventBus = null,
        ?callable $errorLogger = null,
    ) {
        $this->registry = $registry;
        $this->eventBus = $eventBus;
        $this->errorLogger = $errorLogger;
    }

    public function process(Request $request, callable $handler): Response
    {
        $route = self::extractRoute($request);
        $auth = AuthContext::current();
        // 未匹配路由（如 404/405 兜底）或未认证请求不记录操作日志
        if ($route === null || $auth === null) {
            return $handler($request);
        }

        $method = strtoupper($request->method());
        $auditAttr = $this->resolveAuditAttribute($request, $route);

        $shouldAudit = $auditAttr !== null
            ? $auditAttr->isEnabled()
            : in_array($method, self::WRITE_METHODS, true);

        if (!$shouldAudit) {
            return $handler($request);
        }

        $startedAtNs = hrtime(true);

        try {
            /** @var Response $response */
            $response = $handler($request);
        } catch (Throwable $thrown) {
            // 兜底兼容未经 App::getCallback() 包装的直调测试管道：先非阻断记录再原样重抛原业务异常
            $this->safeEmitAudit($request, $route, $auth, $auditAttr, $startedAtNs, null, $thrown);

            throw $thrown;
        }

        // 真实 Webman App::getCallback() 执行链下，内层异常已由框架转为 Response 并挂载于 Response::exception()
        $this->safeEmitAudit($request, $route, $auth, $auditAttr, $startedAtNs, $response, $response->exception());

        return $response;
    }

    /**
     * 先递归脱敏（默认敏感键 + 个人敏感字段 + 注解额外字段），再收缩超长字段，
     * 最终输出严格 <= 8192 字节（含 _truncated 包装标记）的合法 JSON 字符串或 null。
     *
     * @param array<array-key, mixed> $data
     * @param list<string> $extraRedactFields
     */
    public static function encodeRedactedPayload(array $data, array $extraRedactFields = []): ?string
    {
        if ($data === []) {
            return null;
        }

        $redacted = SensitiveDataProcessor::redact($data, $extraRedactFields);
        $shrunk = self::shrinkLongStrings($redacted, self::MAX_STRING_VALUE_BYTES);
        $flags = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE;
        $encoded = json_encode($shrunk, $flags);
        if (!is_string($encoded)) {
            return json_encode(['_truncated' => true, 'original_bytes' => 0, 'preview' => '[unencodable]'], $flags) ?: null;
        }

        $originalBytes = strlen($encoded);
        if ($originalBytes <= self::MAX_PAYLOAD_BYTES) {
            return $encoded;
        }

        // 动态收窄预览字节长度，确保含包装字符与 JSON 转义后最终输出严格 <= 8192 字节且恒为合法 JSON
        $previewLimit = self::MAX_PAYLOAD_BYTES - 128;
        while ($previewLimit >= 0) {
            $preview = mb_strcut($encoded, 0, $previewLimit, 'UTF-8');
            $wrapped = json_encode([
                '_truncated' => true,
                'original_bytes' => $originalBytes,
                'preview' => $preview,
            ], $flags);

            if (is_string($wrapped) && strlen($wrapped) <= self::MAX_PAYLOAD_BYTES) {
                return $wrapped;
            }

            $previewLimit -= 256;
        }

        return json_encode([
            '_truncated' => true,
            'original_bytes' => $originalBytes,
            'preview' => '',
        ], $flags) ?: null;
    }

    private function safeEmitAudit(
        Request $request,
        RouteObject $route,
        AuthContext $auth,
        ?AuditLog $auditAttr,
        int $startedAtNs,
        ?Response $response,
        ?Throwable $exception,
    ): void {
        try {
            $durationMs = (int) round((hrtime(true) - $startedAtNs) / 1_000_000);
            $routeName = $route->getName() !== '' ? $route->getName() : null;
            $rawPerm = $route->param('permission');
            $permissionCode = is_string($rawPerm) && trim($rawPerm) !== '' ? trim($rawPerm) : null;

            $actionLabel = '';
            if ($auditAttr !== null && $auditAttr->action() !== '') {
                $actionLabel = $auditAttr->action();
            } elseif ($routeName !== null) {
                $actionLabel = $routeName;
            }
            $actionLabel = mb_strcut($actionLabel, 0, 64, 'UTF-8');

            $extraRedact = $auditAttr !== null ? $auditAttr->redactFields() : [];
            $recordQuery = $auditAttr === null || $auditAttr->shouldRecordQuery();
            $recordBody = $auditAttr === null || $auditAttr->shouldRecordBody();

            $rawGet = $recordQuery ? $request->get() : [];
            /** @var array<array-key, mixed> $queryData */
            $queryData = is_array($rawGet) ? $rawGet : [];
            $encodedQuery = $recordQuery ? self::encodeRedactedPayload($queryData, $extraRedact) : null;

            $rawPost = $recordBody ? $request->post() : [];
            /** @var array<array-key, mixed> $bodyData */
            $bodyData = is_array($rawPost) ? $rawPost : [];
            $encodedBody = $recordBody ? self::encodeRedactedPayload($bodyData, $extraRedact) : null;

            [$httpStatus, $responseCode, $errorMessage] = self::resolveOutcome($response, $exception);

            $rawUserId = $auth->userId();
            $userId = is_int($rawUserId) ? $rawUserId : (is_numeric($rawUserId) ? (int) $rawUserId : null);

            $rawUa = $request->header('User-Agent');
            $userAgent = is_string($rawUa) ? mb_strcut($rawUa, 0, self::MAX_USER_AGENT_BYTES, 'UTF-8') : '';
            $clientIp = mb_strcut($request->getRealIp(true), 0, 45, 'UTF-8');
            $path = mb_strcut($request->path(), 0, 255, 'UTF-8');
            $createdAt = (new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)))
                ->format('Y-m-d H:i:s');

            $event = new HttpOperationCompletedEvent(
                $userId,
                '',
                strtoupper($request->method()),
                $path,
                $routeName,
                $permissionCode,
                $actionLabel,
                $encodedQuery,
                $encodedBody,
                $httpStatus,
                $responseCode,
                $errorMessage,
                $durationMs,
                $clientIp,
                $userAgent,
                RequestId::current(),
                $createdAt
            );

            $this->resolveEventBus()->dispatch($event);
        } catch (Throwable $auditErr) {
            // 全程隔离审计构造、编码、派发异常，并仅记录白名单安全字段，绝不覆盖原业务响应
            $this->logSafeAuditFailure($request, $route, $auth, $auditErr);
        }
    }

    /**
     * 结合实际 Response 与原生 Response::exception() 提取 HTTP 状态、业务码与脱敏错误摘要（严禁落盘 SQL/堆栈）。
     *
     * @return array{0: int, 1: int, 2: string}
     */
    private static function resolveOutcome(?Response $response, ?Throwable $exception): array
    {
        $httpStatus = $response !== null ? $response->getStatusCode() : 500;
        $envelope = self::tryDecodeJsonEnvelope($response);
        $envelopeCode = isset($envelope['code']) && is_int($envelope['code']) ? $envelope['code'] : null;
        $envelopeMsg = isset($envelope['msg']) && is_string($envelope['msg']) ? trim($envelope['msg']) : '';

        if ($exception !== null) {
            if ($exception instanceof BusinessException) {
                $status = $response !== null ? $httpStatus : $exception->httpStatus();
                $code = $envelopeCode ?? $exception->errorCode();
                $msg = mb_strcut(trim($exception->getMessage()), 0, self::MAX_ERROR_MESSAGE_BYTES, 'UTF-8');

                return [$status, $code, $msg];
            }

            if ($exception instanceof PageNotFoundException || $exception instanceof WebmanSupportNotFoundException) {
                $status = $response !== null ? $httpStatus : 404;

                return [$status, $envelopeCode ?? 40400, 'Resource not found'];
            }

            $status = $response !== null ? $httpStatus : 500;
            if ($status === 404) {
                return [404, $envelopeCode ?? 40400, 'Resource not found'];
            }
            if ($status === 405) {
                return [405, $envelopeCode ?? 40500, 'Method not allowed'];
            }

            // 非业务未预期异常强制脱敏为通用消息，绝不将 SQL 或堆栈写入操作审计表
            return [$status, $envelopeCode ?? ($status * 100), 'Internal Server Error'];
        }

        $code = $envelopeCode ?? ($httpStatus >= 400 ? $httpStatus * 100 : 0);
        $errorMsg = '';
        if ($httpStatus >= 500) {
            $errorMsg = 'Internal Server Error';
        } elseif ($httpStatus >= 400 && $envelopeMsg !== '') {
            $errorMsg = mb_strcut($envelopeMsg, 0, self::MAX_ERROR_MESSAGE_BYTES, 'UTF-8');
        }

        return [$httpStatus, $code, $errorMsg];
    }

    /**
     * @return array<string, mixed>|null
     */
    private static function tryDecodeJsonEnvelope(?Response $response): ?array
    {
        if ($response === null) {
            return null;
        }
        $raw = (string) $response->rawBody();
        if ($raw === '' || ($raw[0] !== '{' && $raw[0] !== '[')) {
            return null;
        }

        $decoded = json_decode($raw, true);

        return is_array($decoded) ? $decoded : null;
    }

    private static function extractRoute(Request $request): ?RouteObject
    {
        /** @var mixed $rawRoute */
        $rawRoute = $request->route;

        return $rawRoute instanceof RouteObject ? $rawRoute : null;
    }

    private function resolveAuditAttribute(Request $request, RouteObject $route): ?AuditLog
    {
        $controller = $request->controller;
        $action = $request->action;

        if ($controller === '' || $action === '') {
            /** @var mixed $cb */
            $cb = $route->getCallback();
            if (is_array($cb) && isset($cb[0], $cb[1]) && is_string($cb[0]) && is_string($cb[1])) {
                $controller = $cb[0];
                $action = $cb[1];
            }
        }

        if ($controller === '' || $action === '') {
            return null;
        }

        $registry = $this->resolveRegistry();
        if ($registry->hasPreloadedAuditLog($controller, $action)) {
            return $registry->auditLogFor($controller, $action);
        }

        return AuditLog::resolveFromReflection($controller, $action);
    }

    /**
     * @param array<array-key, mixed> $data
     * @return array<array-key, mixed>
     */
    private static function shrinkLongStrings(array $data, int $maxBytes): array
    {
        $result = [];
        foreach ($data as $key => $value) {
            if (is_string($value) && strlen($value) > $maxBytes) {
                $result[$key] = mb_strcut($value, 0, $maxBytes, 'UTF-8') . '...[truncated]';
                continue;
            }
            if (is_array($value)) {
                $result[$key] = self::shrinkLongStrings($value, $maxBytes);
                continue;
            }
            $result[$key] = $value;
        }

        return $result;
    }

    private function logSafeAuditFailure(Request $request, RouteObject $route, AuthContext $auth, Throwable $error): void
    {
        try {
            // 严禁记录原始 $error->getMessage()（可能含 SQL、绑定参数或敏感文本），仅记录白名单字段与预定义错误分类
            $safeContext = [
                'event' => HttpOperationCompletedEvent::class,
                'request_id' => RequestId::current(),
                'user_id' => $auth->userId(),
                'method' => strtoupper($request->method()),
                'path' => mb_strcut($request->path(), 0, 255, 'UTF-8'),
                'route_name' => $route->getName(),
                'exception_class' => $error::class,
                'error_category' => 'audit_pipeline_error',
            ];

            if ($this->errorLogger !== null) {
                ($this->errorLogger)('Operation audit pipeline failed.', $safeContext);

                return;
            }

            if (Config::get('log.default') !== null) {
                Log::error('Operation audit pipeline failed.', $safeContext);
            }
        } catch (Throwable) {
            // 错误日志自身异常也必须彻底吸收，绝不影响业务响应
        }
    }

    private function resolveRegistry(): ModuleRegistry
    {
        return $this->registry ?? ModuleRegistry::instance();
    }

    private function resolveEventBus(): EventBus
    {
        return $this->eventBus ?? EventBus::instance();
    }
}
