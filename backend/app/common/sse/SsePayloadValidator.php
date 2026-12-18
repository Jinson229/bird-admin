<?php

declare(strict_types=1);

namespace app\common\sse;

use DateTimeImmutable;
use DateTimeInterface;
use DateTimeZone;
use InvalidArgumentException;

/**
 * SSE 通知载荷无状态校验与规范化器：
 * 严格约束 5 级枚举、合法进度范围、自动消失时长边界与单斜杠站内安全跳转路径，
 * 自动补齐全局唯一 id 与 Asia/Shanghai ISO 8601 时间戳。
 *
 * @phpstan-type SseActionPayload array{label: string, to: string}
 * @phpstan-type SseNotificationPayload array{
 *     id: string,
 *     level: string,
 *     title: string,
 *     content: string,
 *     created_at: string,
 *     category: string|null,
 *     topic: string|null,
 *     duration_ms: int|null,
 *     progress: int|float|null,
 *     action: SseActionPayload|null
 * }
 */
final class SsePayloadValidator
{
    public const int MIN_DURATION_MS = 1000;

    public const int MAX_DURATION_MS = 60000;

    public const int DEFAULT_DURATION_MS = 5000;

    public const string TIMEZONE = 'Asia/Shanghai';

    /**
     * 校验并规范化通知载荷，非法入参立即抛出 InvalidArgumentException。
     *
     * @param array<string, mixed> $input
     * @return SseNotificationPayload
     */
    public static function normalizeNotification(array $input): array
    {
        $level = self::resolveLevel($input['level'] ?? null);

        $title = self::requireNonEmptyString($input['title'] ?? null, 'title', 160);
        $content = self::requireNonEmptyString($input['content'] ?? null, 'content', 2000);

        $id = self::resolveId($input['id'] ?? null);
        $createdAt = self::resolveCreatedAt($input['created_at'] ?? null);
        $category = self::optionalTrimmedString($input['category'] ?? null, 'category', 64);
        $topic = self::optionalTrimmedString($input['topic'] ?? null, 'topic', 128);
        $durationMs = self::resolveDurationMs($input['duration_ms'] ?? null, $level);
        $progress = self::resolveProgress($input['progress'] ?? null, $level);
        $action = self::resolveAction($input['action'] ?? null);

        return [
            'id' => $id,
            'level' => $level->value,
            'title' => $title,
            'content' => $content,
            'created_at' => $createdAt,
            'category' => $category,
            'topic' => $topic,
            'duration_ms' => $durationMs,
            'progress' => $progress,
            'action' => $action,
        ];
    }

    /**
     * 校验站内安全跳转路径：仅允许单斜杠开头的相对路径，拒绝协议头、双斜杠、反斜杠与控制字符。
     */
    public static function isSafeInternalPath(string $path): bool
    {
        if ($path === '' || !str_starts_with($path, '/')) {
            return false;
        }
        if (str_starts_with($path, '//') || str_contains($path, '\\')) {
            return false;
        }
        if (preg_match('/[\x00-\x1F\x7F\s]/', $path) === 1) {
            return false;
        }
        if (preg_match('/^[a-zA-Z][a-zA-Z0-9+.-]*:/', ltrim($path, '/')) === 1) {
            return false;
        }

        return true;
    }

    public static function formatIsoNow(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone(self::TIMEZONE)))->format(DateTimeInterface::ATOM);
    }

    private static function resolveLevel(mixed $raw): SseLevel
    {
        if ($raw instanceof SseLevel) {
            return $raw;
        }
        if (!is_string($raw)) {
            throw new InvalidArgumentException('Invalid SSE notification level: must be string or SseLevel.');
        }

        $level = SseLevel::tryFrom(strtolower(trim($raw)));
        if ($level === null) {
            throw new InvalidArgumentException('Invalid SSE notification level: ' . $raw);
        }

        return $level;
    }

    private static function requireNonEmptyString(mixed $raw, string $field, int $maxLen): string
    {
        if (!is_string($raw)) {
            throw new InvalidArgumentException(sprintf('SSE notification %s must be a non-empty string.', $field));
        }

        $trimmed = trim($raw);
        if ($trimmed === '') {
            throw new InvalidArgumentException(sprintf('SSE notification %s cannot be empty.', $field));
        }
        if (mb_strlen($trimmed) > $maxLen) {
            throw new InvalidArgumentException(sprintf('SSE notification %s exceeds max length %d.', $field, $maxLen));
        }

        return $trimmed;
    }

    private static function resolveId(mixed $raw): string
    {
        if ($raw === null || $raw === '') {
            return 'sse-' . bin2hex(random_bytes(12));
        }
        if (!is_string($raw)) {
            throw new InvalidArgumentException('SSE notification id must be a string.');
        }

        // 严格拒绝 CR/LF/NUL 等控制字符，防止通过 SSE id 字段注入伪造 event: 帧头
        if (preg_match('/[\x00-\x1F\x7F]/', $raw) === 1) {
            throw new InvalidArgumentException('SSE notification id cannot contain control or newline characters.');
        }

        $trimmed = trim($raw);
        if ($trimmed === '' || mb_strlen($trimmed) > 128) {
            throw new InvalidArgumentException('SSE notification id must be 1..128 characters.');
        }

        return $trimmed;
    }

    private static function resolveCreatedAt(mixed $raw): string
    {
        if ($raw === null || $raw === '') {
            return self::formatIsoNow();
        }
        if ($raw instanceof DateTimeInterface) {
            return DateTimeImmutable::createFromInterface($raw)
                ->setTimezone(new DateTimeZone(self::TIMEZONE))
                ->format(DateTimeInterface::ATOM);
        }
        if (!is_string($raw)) {
            throw new InvalidArgumentException('SSE notification created_at must be an ISO 8601 string or DateTimeInterface.');
        }

        try {
            $parsed = new DateTimeImmutable($raw);
        } catch (\Throwable) {
            throw new InvalidArgumentException('Invalid SSE notification created_at timestamp.');
        }

        return $parsed->setTimezone(new DateTimeZone(self::TIMEZONE))->format(DateTimeInterface::ATOM);
    }

    private static function optionalTrimmedString(mixed $raw, string $field, int $maxLen): ?string
    {
        if ($raw === null) {
            return null;
        }
        if (!is_string($raw)) {
            throw new InvalidArgumentException(sprintf('SSE notification %s must be a string or null.', $field));
        }

        $trimmed = trim($raw);
        if ($trimmed === '') {
            return null;
        }
        if (mb_strlen($trimmed) > $maxLen) {
            throw new InvalidArgumentException(sprintf('SSE notification %s exceeds max length %d.', $field, $maxLen));
        }

        return $trimmed;
    }

    private static function resolveDurationMs(mixed $raw, SseLevel $level): ?int
    {
        // warning / alert / progress 为非自动消失类型，显式归零为 null 防止客户端误启用倒计时
        if (!$level->isAutoDismiss()) {
            if ($raw !== null && !is_int($raw)) {
                throw new InvalidArgumentException('SSE notification duration_ms must be an integer or null.');
            }

            return null;
        }

        if ($raw === null) {
            return self::DEFAULT_DURATION_MS;
        }
        if (!is_int($raw)) {
            throw new InvalidArgumentException('SSE notification duration_ms must be an integer.');
        }
        if ($raw < self::MIN_DURATION_MS || $raw > self::MAX_DURATION_MS) {
            throw new InvalidArgumentException(sprintf(
                'SSE notification duration_ms must be between %d and %d.',
                self::MIN_DURATION_MS,
                self::MAX_DURATION_MS,
            ));
        }

        return $raw;
    }

    private static function resolveProgress(mixed $raw, SseLevel $level): int|float|null
    {
        if ($raw === null) {
            return null;
        }
        if (!is_int($raw) && !is_float($raw)) {
            throw new InvalidArgumentException('SSE notification progress must be a number between 0 and 100 or null.');
        }
        if (is_nan((float) $raw) || is_infinite((float) $raw) || $raw < 0 || $raw > 100) {
            throw new InvalidArgumentException('SSE notification progress must be between 0 and 100.');
        }

        // 仅 progress 级别保留进度条数值语义；其余级别允许省略或归空
        if ($level !== SseLevel::PROGRESS) {
            return null;
        }

        return is_int($raw) ? $raw : round($raw, 2);
    }

    /**
     * @return SseActionPayload|null
     */
    private static function resolveAction(mixed $raw): ?array
    {
        if ($raw === null) {
            return null;
        }
        if (!is_array($raw)) {
            throw new InvalidArgumentException('SSE notification action must be an array {label, to} or null.');
        }

        $label = self::requireNonEmptyString($raw['label'] ?? null, 'action.label', 48);
        $toRaw = $raw['to'] ?? null;
        if (!is_string($toRaw)) {
            throw new InvalidArgumentException('SSE notification action.to must be a safe internal path string.');
        }

        $to = trim($toRaw);
        if (!self::isSafeInternalPath($to)) {
            throw new InvalidArgumentException('Unsafe SSE notification action.to path: ' . $to);
        }

        return [
            'label' => $label,
            'to' => $to,
        ];
    }
}
