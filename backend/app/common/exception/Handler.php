<?php

declare(strict_types=1);

namespace app\common\exception;

use app\common\http\JsonResponder;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\RequestId;
use app\common\i18n\RequestLocale;
use app\common\i18n\Translator;
use Illuminate\Database\RecordNotFoundException;
use support\exception\InputTypeException;
use support\exception\InputValueException;
use support\exception\MissingInputException;
use support\exception\NotFoundException as WebmanSupportNotFoundException;
use support\exception\PageNotFoundException;
use support\validation\ValidationException as WebmanValidationException;
use Throwable;
use Webman\Exception\ExceptionHandler;
use Webman\Http\Request;
use Webman\Http\Response;

/**
 * 全局异常渲染器：将自研异常与 Webman/Illuminate 框架异常统一转为标准 JSON 信封，
 * 按当前请求语言输出兜底错误消息，始终附带 X-Request-Id、Content-Language 与受控 CORS 响应头，
 * 且在非 debug 模式下屏蔽内部细节。
 */
final class Handler extends ExceptionHandler
{
    /** @var array<int, class-string<Throwable>> */
    public $dontReport = [
        BusinessException::class,
        PageNotFoundException::class,
        WebmanSupportNotFoundException::class,
        RecordNotFoundException::class,
        InputTypeException::class,
        InputValueException::class,
        MissingInputException::class,
        WebmanValidationException::class,
    ];

    public function render(Request $request, Throwable $exception): Response
    {
        $requestId = RequestId::resolve($request);
        $locale = RequestLocale::ensureFromRequest($request);
        $headers = [
            RequestId::HEADER => $requestId,
            RequestLocale::CONTENT_HEADER => RequestLocale::toHttpTag($locale),
        ];
        $response = $this->buildErrorResponse($exception, $headers, $locale);
        CorsMiddleware::applyResponseHeaders($request, $response);

        return $response;
    }

    /**
     * @param array<string, string> $headers
     */
    private function buildErrorResponse(Throwable $exception, array $headers, string $locale): Response
    {
        if ($exception instanceof ValidationException) {
            return JsonResponder::error(
                $exception->errorCode(),
                $exception->getMessage(),
                422,
                $exception->errors() ?? [],
                $headers
            );
        }

        if ($exception instanceof WebmanValidationException) {
            $message = $exception->getMessage() !== ''
                ? $exception->getMessage()
                : Translator::trans('http.validation_failed', [], Translator::DOMAIN_COMMON, $locale);

            return JsonResponder::error(
                42200,
                $message,
                422,
                ['_general' => [$message]],
                $headers
            );
        }

        if (
            $exception instanceof InputTypeException
            || $exception instanceof InputValueException
            || $exception instanceof MissingInputException
        ) {
            $message = $exception->getMessage() !== ''
                ? $exception->getMessage()
                : Translator::trans('http.invalid_input', [], Translator::DOMAIN_COMMON, $locale);

            return JsonResponder::error(
                42200,
                $message,
                422,
                ['_input' => [$message]],
                $headers
            );
        }

        if ($exception instanceof BusinessException) {
            return JsonResponder::error(
                $exception->errorCode(),
                $exception->getMessage(),
                $exception->httpStatus(),
                $exception->errors(),
                $headers
            );
        }

        if (
            $exception instanceof PageNotFoundException
            || $exception instanceof WebmanSupportNotFoundException
            || $exception instanceof RecordNotFoundException
        ) {
            return JsonResponder::error(
                40400,
                Translator::trans('http.not_found', [], Translator::DOMAIN_COMMON, $locale),
                404,
                null,
                $headers
            );
        }

        $message = $this->debug && $exception->getMessage() !== ''
            ? $exception->getMessage()
            : Translator::trans('http.internal_error', [], Translator::DOMAIN_COMMON, $locale);

        return JsonResponder::error(
            50000,
            $message,
            500,
            null,
            $headers
        );
    }
}
