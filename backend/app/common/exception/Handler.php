<?php

declare(strict_types=1);

namespace app\common\exception;

use app\common\http\JsonResponder;
use app\common\http\middleware\CorsMiddleware;
use app\common\http\RequestId;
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
 * 始终附带 X-Request-Id 与受控 CORS 响应头，且在非 debug 模式下屏蔽内部细节。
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
        $headers = [RequestId::HEADER => $requestId];
        $response = $this->buildErrorResponse($exception, $headers);
        CorsMiddleware::applyResponseHeaders($request, $response);

        return $response;
    }

    /**
     * @param array<string, string> $headers
     */
    private function buildErrorResponse(Throwable $exception, array $headers): Response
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
            $message = $exception->getMessage() !== '' ? $exception->getMessage() : 'Validation failed';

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
            $message = $exception->getMessage() !== '' ? $exception->getMessage() : 'Invalid input parameter';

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
                'Resource not found',
                404,
                null,
                $headers
            );
        }

        $message = $this->debug && $exception->getMessage() !== ''
            ? $exception->getMessage()
            : 'Internal server error';

        return JsonResponder::error(
            50000,
            $message,
            500,
            null,
            $headers
        );
    }
}
