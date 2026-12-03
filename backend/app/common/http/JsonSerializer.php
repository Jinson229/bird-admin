<?php

declare(strict_types=1);

namespace app\common\http;

use BackedEnum;
use DateTimeImmutable;
use DateTimeInterface;
use DateTimeZone;
use JsonSerializable;
use UnitEnum;

final class JsonSerializer
{
    public const int JS_MAX_SAFE_INTEGER = 9007199254740991;

    public const string DEFAULT_TIMEZONE = 'Asia/Shanghai';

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
