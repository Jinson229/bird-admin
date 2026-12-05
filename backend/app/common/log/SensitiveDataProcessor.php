<?php

declare(strict_types=1);

namespace app\common\log;

use app\common\http\RequestId;
use Monolog\Processor\ProcessorInterface;

/**
 * Monolog 日志脱敏处理器：写入前递归掩码敏感字段，并自动注入当前请求的 X-Request-Id。
 *
 * @phpstan-import-type Record from \Monolog\Logger
 */
final class SensitiveDataProcessor implements ProcessorInterface
{
    public const string MASK = '***';

    private const string SENSITIVE_KEY_PATTERN = '/password|passwd|secret|token|authorization|cookie|api_key|private_key/i';

    /**
     * @phpstan-param Record $record
     * @phpstan-return Record
     */
    public function __invoke(array $record): array
    {
        $record['context'] = $this->redactArray($record['context']);
        $record['extra'] = $this->redactArray($record['extra']);

        $requestId = RequestId::current();
        if ($requestId !== null && !isset($record['extra']['request_id'])) {
            $record['extra']['request_id'] = $requestId;
        }

        return $record;
    }

    /**
     * @param array<array-key, mixed> $data
     * @return array<array-key, mixed>
     */
    private function redactArray(array $data): array
    {
        $sanitized = [];
        foreach ($data as $key => $value) {
            if (is_string($key) && preg_match(self::SENSITIVE_KEY_PATTERN, $key) === 1) {
                $sanitized[$key] = self::MASK;
                continue;
            }

            if (is_array($value)) {
                $sanitized[$key] = $this->redactArray($value);
                continue;
            }

            $sanitized[$key] = $value;
        }

        return $sanitized;
    }
}
