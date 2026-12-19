<?php

declare(strict_types=1);

namespace app\common\validation;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;

/**
 * 统一分页参数校验器：默认 page=1、page_size=20，硬上限 100，严格要求整数且越界即抛 HTTP 422。
 */
final class PaginationValidator extends BaseValidator
{
    public const int DEFAULT_PAGE = 1;

    public const int DEFAULT_PAGE_SIZE = 20;

    public const int MAX_PAGE_SIZE = 100;

    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'page' => ['sometimes', 'integer', 'min:1'],
        'page_size' => ['sometimes', 'integer', 'min:1', 'max:100'],
    ];

    /**
     * @param array<string, mixed> $input
     * @return array{page: int, page_size: int}
     */
    public static function resolve(array $input): array
    {
        $errors = [];

        $page = self::DEFAULT_PAGE;
        if (array_key_exists('page', $input) && $input['page'] !== null && $input['page'] !== '') {
            $parsedPage = self::parseStrictInt($input['page']);
            if ($parsedPage === null) {
                $errors['page'][] = Translator::trans('pagination.page_integer', [], Translator::DOMAIN_VALIDATION);
            } elseif ($parsedPage < 1) {
                $errors['page'][] = Translator::trans('pagination.page_min', [], Translator::DOMAIN_VALIDATION);
            } else {
                $page = $parsedPage;
            }
        }

        $pageSize = self::DEFAULT_PAGE_SIZE;
        if (array_key_exists('page_size', $input) && $input['page_size'] !== null && $input['page_size'] !== '') {
            $parsedSize = self::parseStrictInt($input['page_size']);
            if ($parsedSize === null) {
                $errors['page_size'][] = Translator::trans('pagination.page_size_integer', [], Translator::DOMAIN_VALIDATION);
            } elseif ($parsedSize < 1) {
                $errors['page_size'][] = Translator::trans('pagination.page_size_min', [], Translator::DOMAIN_VALIDATION);
            } elseif ($parsedSize > self::MAX_PAGE_SIZE) {
                $errors['page_size'][] = Translator::trans(
                    'pagination.page_size_max',
                    ['max' => self::MAX_PAGE_SIZE],
                    Translator::DOMAIN_VALIDATION
                );
            } else {
                $pageSize = $parsedSize;
            }
        }

        if ($errors !== []) {
            $firstGroup = reset($errors);
            $firstMessage = $firstGroup[0];

            throw new ValidationException($firstMessage, $errors);
        }

        return [
            'page' => $page,
            'page_size' => $pageSize,
        ];
    }

    public static function parseStrictInt(mixed $value): ?int
    {
        if (is_int($value)) {
            return $value;
        }

        if (is_string($value)) {
            $trimmed = trim($value);
            if ($trimmed !== '' && preg_match('/^-?\d+$/', $trimmed) === 1) {
                $filtered = filter_var($trimmed, FILTER_VALIDATE_INT);

                return $filtered === false ? null : $filtered;
            }
        }

        return null;
    }
}
