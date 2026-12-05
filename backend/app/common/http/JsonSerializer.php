<?php

declare(strict_types=1);

namespace app\common\http;

use BackedEnum;
use DateTimeImmutable;
use DateTimeInterface;
use DateTimeZone;
use JsonSerializable;
use UnitEnum;

/**
 * 响应数据序列化器：将超出 JS 安全整数范围的整型转为字符串、将 DateTimeInterface 转为 Asia/Shanghai ISO 8601，并显式保留 null 语义。
 */
final class JsonSerializer
{
    public const int JS_MAX_SAFE_INTEGER = 9007199254740991;

    public const string DEFAULT_TIMEZONE = 'Asia/Shanghai';

    /**
     * 将数据库 DATETIME 字符串或 DateTimeInterface 显式格式化为带 Asia/Shanghai 偏移的 ISO 8601；
     * null 原样保留为 null，不混用空字符串。
     */
    public static function formatDateTime(mixed $value): ?string
    {
        if ($value === null) {
            return null;
        }

        $timezone = new DateTimeZone(self::DEFAULT_TIMEZONE);

        if ($value instanceof DateTimeInterface) {
            return DateTimeImmutable::createFromInterface($value)
                ->setTimezone($timezone)
                ->format(DateTimeInterface::ATOM);
        }

        if (!is_string($value)) {
            return null;
        }

        $trimmed = trim($value);
        if ($trimmed === '') {
            return null;
        }

        $parsed = DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $trimmed, $timezone);
        if ($parsed !== false) {
            return $parsed->format(DateTimeInterface::ATOM);
        }

        $parsedMicro = DateTimeImmutable::createFromFormat('!Y-m-d H:i:s.u', $trimmed, $timezone);
        if ($parsedMicro !== false) {
            return $parsedMicro->format(DateTimeInterface::ATOM);
        }

        try {
            return (new DateTimeImmutable($trimmed, $timezone))
                ->setTimezone($timezone)
                ->format(DateTimeInterface::ATOM);
        } catch (\Throwable) {
            return $trimmed;
        }
    }

    public static function normalize(mixed $value): mixed
    {
        if ($value === null || is_bool($value) || is_string($value) || is_float($value)) {
            return $value;
        }

        if (is_int($value)) {
            if ($value > self::JS_MAX_SAFE_INTEGER || $value < -self::JS_MAX_SAFE_INTEGER) {
                return (string) $value;
            }

            return $value;
        }

        if ($value instanceof DateTimeInterface) {
            $timezone = new DateTimeZone(self::DEFAULT_TIMEZONE);

            return DateTimeImmutable::createFromInterface($value)
                ->setTimezone($timezone)
                ->format(DateTimeInterface::ATOM);
        }

        if ($value instanceof BackedEnum) {
            return self::normalize($value->value);
        }

        if ($value instanceof UnitEnum) {
            return $value->name;
        }

        if ($value instanceof JsonSerializable) {
            return self::normalize($value->jsonSerialize());
        }

        if (is_array($value)) {
            $result = [];
            foreach ($value as $key => $item) {
                $result[$key] = self::normalize($item);
            }

            return $result;
        }

        if (is_object($value)) {
            return self::normalize(get_object_vars($value));
        }

        return null;
    }
}
