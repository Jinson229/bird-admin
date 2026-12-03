<?php

declare(strict_types=1);

use app\common\exception\ValidationException;
use app\common\validation\BaseValidator;
use app\common\validation\PaginationValidator;

final class SampleUserValidator extends BaseValidator
{
    /** @var array<string, string|list<string>> */
    protected array $rules = [
        'username' => ['required', 'string', 'min:3'],
        'email' => ['required', 'email'],
    ];
}

test('BaseValidator throws HTTP 422 ValidationException with all field-level errors', function (): void {
    try {
        SampleUserValidator::make(['username' => 'ab', 'email' => 'not-an-email'])->validate();
        $this->fail('Expected ValidationException was not thrown.');
    } catch (ValidationException $e) {
        expect($e->httpStatus())->toBe(422)
            ->and($e->errorCode())->toBe(42200)
            ->and($e->errors())->toBeArray()
            ->and(array_keys($e->errors() ?? []))->toContain('username', 'email');
    }
});

test('PaginationValidator returns defaults and rejects out-of-bounds or non-integer values with 422', function (): void {
    expect(PaginationValidator::resolve([]))->toBe(['page' => 1, 'page_size' => 20])
        ->and(PaginationValidator::resolve(['page' => '2', 'page_size' => '100']))->toBe(['page' => 2, 'page_size' => 100]);

    $invalidPayloads = [
        ['page_size' => 101],
        ['page_size' => 0],
        ['page_size' => -5],
        ['page' => 0],
        ['page' => 'abc'],
        ['page_size' => '10.5'],
        ['page' => true],
        ['page_size' => [10]],
    ];

    foreach ($invalidPayloads as $payload) {
        try {
            PaginationValidator::resolve($payload);
            $this->fail('Expected ValidationException for payload: ' . json_encode($payload));
        } catch (ValidationException $e) {
            expect($e->httpStatus())->toBe(422)
                ->and($e->errors())->not->toBeEmpty();
        }
    }
});
