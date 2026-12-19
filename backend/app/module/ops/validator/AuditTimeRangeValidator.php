<?php

declare(strict_types=1);

namespace app\module\ops\validator;

use app\common\http\JsonSerializer;
use app\common\i18n\Translator;
use DateTimeImmutable;
use DateTimeZone;

/**
 * 审计日志时间范围筛选公共解析器：
 * 接受带时区偏移的 ISO 8601（如 2026-12-07T00:00:00+08:00 / Z）与 Y-m-d H:i:s（按 Asia/Shanghai 解释），
 * 统一换算为 Asia/Shanghai 的数据库 DATETIME 字符串用于闭区间检索（created_at >= start_time AND created_at <= end_time）。
 */
final class AuditTimeRangeValidator
{
    /**
     * @param array<string, mixed> $input
     * @param array<string, list<string>> $errors
     * @return array{start_time: ?string, end_time: ?string}
     */
    public static function parseRange(array $input, array &$errors): array
    {
        $startTime = self::parseSingleField($input, 'start_time', $errors);
        $endTime = self::parseSingleField($input, 'end_time', $errors);

        if ($startTime !== null && $endTime !== null && $startTime > $endTime) {
            $errors['end_time'][] = Translator::trans('custom_rules.end_before_start', [], 'ops_validation');
        }

        return [
            'start_time' => $startTime,
            'end_time' => $endTime,
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @param array<string, list<string>> $errors
     */
    private static function parseSingleField(array $input, string $field, array &$errors): ?string
    {
        if (!array_key_exists($field, $input) || $input[$field] === null) {
            return null;
        }

        if (!is_string($input[$field])) {
            $fieldLabel = Translator::trans('attributes.' . $field, [], 'ops_validation');
            $errors[$field][] = Translator::trans('custom_rules.datetime_invalid', ['field' => $fieldLabel], 'ops_validation');

            return null;
        }

        $raw = trim($input[$field]);
        if ($raw === '') {
            return null;
        }

        $targetTz = new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE);
        $parsed = self::tryParseStrictDateTime($raw, $targetTz);
        if ($parsed === null) {
            $fieldLabel = Translator::trans('attributes.' . $field, [], 'ops_validation');
            $errors[$field][] = Translator::trans('custom_rules.datetime_invalid', ['field' => $fieldLabel], 'ops_validation');

            return null;
        }

        return $parsed->setTimezone($targetTz)->format('Y-m-d H:i:s');
    }

    private static function tryParseStrictDateTime(string $raw, DateTimeZone $defaultTz): ?DateTimeImmutable
    {
        // 1. 精确匹配 Y-m-d H:i:s（无时区按 Asia/Shanghai 解释）
        if (preg_match('/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $raw) === 1) {
            $dt = DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $raw, $defaultTz);
            $lastErrors = DateTimeImmutable::getLastErrors();
            if ($dt instanceof DateTimeImmutable && ($lastErrors === false || ($lastErrors['warning_count'] === 0 && $lastErrors['error_count'] === 0))) {
                return $dt;
            }

            return null;
        }

        // 2. 严格匹配带时区偏移或 Z 的 ISO 8601（可选毫秒/微秒）
        if (preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+\-]\d{2}:\d{2})$/', $raw) === 1) {
            $formats = [
                'Y-m-d\TH:i:s.uP',
                'Y-m-d\TH:i:sP',
            ];
            foreach ($formats as $format) {
                $dt = DateTimeImmutable::createFromFormat('!' . $format, $raw);
                $lastErrors = DateTimeImmutable::getLastErrors();
                if ($dt instanceof DateTimeImmutable && ($lastErrors === false || ($lastErrors['warning_count'] === 0 && $lastErrors['error_count'] === 0))) {
                    return $dt;
                }
            }
        }

        return null;
    }
}
