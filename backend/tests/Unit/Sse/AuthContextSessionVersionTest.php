<?php

declare(strict_types=1);

use app\common\auth\AuthContext;

test('AuthContext carries optional sessionVersion while preserving backward-compatible constructor defaults', function (): void {
    $legacy = new AuthContext(101, ['system:user:list'], ['all' => false], false, 'hash-a');
    expect($legacy->userId())->toBe(101);
    expect($legacy->tokenHash())->toBe('hash-a');
    expect($legacy->sessionVersion())->toBeNull();

    $versioned = new AuthContext(101, ['system:user:list'], ['all' => false], false, 'hash-b', 4);
    expect($versioned->tokenHash())->toBe('hash-b');
    expect($versioned->sessionVersion())->toBe(4);
});
