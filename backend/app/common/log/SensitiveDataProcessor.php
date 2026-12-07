<?php

declare(strict_types=1);

namespace app\common\log;

use app\common\http\RequestId;
use Monolog\Processor\ProcessorInterface;

/**
 * 统一敏感数据脱敏器与 Monolog 处理器：
 * 递归掩码密码、令牌、密钥及个人敏感字段（email/phone/mobile/id_card/bank_card），
 * 供 Monolog 日志与操作审计中间件共同复用，避免敏感明文落盘。
 *
 * @phpstan-import-type Record from \Monolog\Logger
 */
final class SensitiveDataProcessor implements ProcessorInterface
{
    public const string MASK = '***';

    private const string SENSITIVE_KEY_PATTERN = '/password|passwd|secret|token|authorization|cookie|api_key|private_key|email|phone|mobile|id_card|bank_card/i';

    /**
     * 递归脱敏任意关联/嵌套数组：支持叠加调用方指定的额外敏感键名（不区分大小写精确匹配）。
     *
     * @param array<array-key, mixed> $data
     * @param list<string> $extraSensitiveKeys
     * @return array<array-key, mixed>
     */
    public static function redact(array $data, array $extraSensitiveKeys = []): array
    {
        $extraLowerMap = [];
        foreach ($extraSensitiveKeys as $extraKey) {
            $trimmed = strtolower(trim($extraKey));
            if ($trimmed !== '') {
                $extraLowerMap[$trimmed] = true;
            }
        }

        return self::redactRecursive($data, $extraLowerMap);
    }

    /**
     * @phpstan-param Record $record
     * @phpstan-return Record
     */
    public function __invoke(array $record): array
    {
        $record['context'] = self::redact($record['context']);
        $record['extra'] = self::redact($record['extra']);

        $requestId = RequestId::current();
        if ($requestId !== null && !isset($record['extra']['request_id'])) {
            $record['extra']['request_id'] = $requestId;
        }

        return $record;
    }

    /**
     * @param array<array-key, mixed> $data
     * @param array<string, true> $extraLowerMap
     * @return array<array-key, mixed>
     */
    private static function redactRecursive(array $data, array $extraLowerMap): array
    {
        $sanitized = [];
        foreach ($data as $key => $value) {
            if (is_string($key) && self::isSensitiveKey($key, $extraLowerMap)) {
                $sanitized[$key] = self::MASK;
                continue;
            }

            if (is_array($value)) {
                $sanitized[$key] = self::redactRecursive($value, $extraLowerMap);
                continue;
            }

            $sanitized[$key] = $value;
        }

        return $sanitized;
    }

    /**
     * @param array<string, true> $extraLowerMap
     */
    private static function isSensitiveKey(string $key, array $extraLowerMap): bool
    {
        if (preg_match(self::SENSITIVE_KEY_PATTERN, $key) === 1) {
            return true;
        }

        return isset($extraLowerMap[strtolower($key)]);
    }
}
