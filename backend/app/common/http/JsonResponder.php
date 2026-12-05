<?php

declare(strict_types=1);

namespace app\common\http;

use support\Response;

/**
 * 统一 JSON 响应构造器，输出标准 { code, msg, data }（及 422 errors）信封并执行响应数据序列化。
 */
final class JsonResponder
{
    /**
     * @param array<string, string> $headers
     */
    public static function success(
        mixed $data = null,
        string $msg = 'ok',
        int $httpStatus = 200,
        array $headers = [],
    ): Response {
        $payload = [
            'code' => 0,
            'msg' => $msg,
            'data' => JsonSerializer::normalize($data),
        ];

        return self::buildResponse($payload, $httpStatus, $headers);
    }

    /**
     * @param array<string, list<string>>|null $errors
     * @param array<string, string> $headers
     */
    public static function error(
        int $code,
        string $msg,
        int $httpStatus = 400,
        ?array $errors = null,
        array $headers = [],
    ): Response {
        $payload = [
            'code' => $code,
            'msg' => $msg,
            'data' => null,
        ];

        if ($errors !== null) {
            $payload['errors'] = $errors;
        }

        return self::buildResponse($payload, $httpStatus, $headers);
    }

    /**
     * @param array<string, mixed> $payload
     * @param array<string, string> $headers
     */
    private static function buildResponse(array $payload, int $httpStatus, array $headers): Response
    {
        $responseHeaders = array_merge(
            ['Content-Type' => 'application/json; charset=utf-8'],
            $headers
        );

        $body = json_encode(
            $payload,
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR
        );

        return new Response($httpStatus, $responseHeaders, $body);
    }
}
