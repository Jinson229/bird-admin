<?php

declare(strict_types=1);

use Illuminate\Database\Query\Builder;
use PHPStanRules\DatabaseGuardPolicy;

test('DatabaseGuardPolicy covers 100% of public write methods on Illuminate Query Builder', function (): void {
    $ref = new ReflectionClass(Builder::class);
    $actualWriteMethods = [];
    foreach ($ref->getMethods(ReflectionMethod::IS_PUBLIC) as $method) {
        $name = $method->getName();
        if (preg_match('/^(insert|upsert|update|increment|decrement|delete|truncate)/i', $name) === 1) {
            $actualWriteMethods[] = strtolower($name);
        }
    }
    sort($actualWriteMethods);

    $missing = array_values(array_diff($actualWriteMethods, DatabaseGuardPolicy::FORBIDDEN_BUILDER_WRITE_METHODS));
    expect($missing)->toBe([]);
});

test('PHPStan custom rules reject readonly modifiers, all Builder write methods including incrementEach, and direct Connection/Db bypasses', function (): void {
    $backendDir = dirname(__DIR__, 3);
    $phpstanBin = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg($backendDir . '/vendor/bin/phpstan');
    $config = escapeshellarg($backendDir . '/phpstan.neon');
    $readonlyFixture = escapeshellarg($backendDir . '/tests/Fixtures/Invalid/ReadonlyViolation.php');
    $builderFixture = escapeshellarg($backendDir . '/tests/Fixtures/Invalid/RawBuilderWriteViolation.php');

    $output = [];
    $exitCode = 0;
    exec(
        sprintf('%s analyse -c %s --no-progress --error-format=json %s %s 2>/dev/null', $phpstanBin, $config, $readonlyFixture, $builderFixture),
        $output,
        $exitCode
    );

    expect($exitCode)->not->toBe(0);

    /** @var array<string, mixed> $decoded */
    $decoded = json_decode(implode("\n", $output), true, 512, JSON_THROW_ON_ERROR);
    /** @var array<string, array{messages: list<array{identifier?: string, message: string}>}> $files */
    $files = $decoded['files'];

    $identifiers = [];
    $messages = [];
    foreach ($files as $fileResult) {
        foreach ($fileResult['messages'] as $msg) {
            if (isset($msg['identifier'])) {
                $identifiers[] = $msg['identifier'];
            }
            $messages[] = $msg['message'];
        }
    }

    $joinedMessages = implode("\n", $messages);
    expect($identifiers)
        ->toContain('birdAdmin.forbidReadonlyClass')
        ->toContain('birdAdmin.forbidReadonlyProperty')
        ->toContain('birdAdmin.forbidReadonlyPromotedProperty')
        ->toContain('birdAdmin.forbidRawBuilderWrite')
        ->toContain('birdAdmin.forbidRawDbTable')
        ->toContain('birdAdmin.forbidDirectTransaction')
        ->and($joinedMessages)
        ->toContain('Builder::incrementEach()')
        ->toContain('Builder::decrementEach()')
        ->toContain('Builder::insertOrIgnoreUsing()')
        ->toContain('Builder::updateFrom()')
        ->toContain('Connection::beginTransaction()')
        ->toContain('Connection::table()');
});
