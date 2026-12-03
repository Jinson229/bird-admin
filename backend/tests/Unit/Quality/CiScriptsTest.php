<?php

declare(strict_types=1);

/**
 * @param list<string> $changedFiles
 * @return array<string, string>
 */
function runChangeClassifier(array $changedFiles, string $eventName = 'pull_request'): array
{
    $script = dirname(__DIR__, 4) . '/scripts/ci/classify-changes.sh';
    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];

    $proc = proc_open(['bash', $script, $eventName], $descriptors, $pipes);
    expect(is_resource($proc))->toBeTrue();

    fwrite($pipes[0], implode("\n", $changedFiles) . "\n");
    fclose($pipes[0]);

    $stdout = stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    fclose($pipes[2]);

    $code = proc_close($proc);
    expect($code)->toBe(0);

    $result = [];
    foreach (explode("\n", trim((string) $stdout)) as $line) {
        if (str_contains($line, '=')) {
            [$k, $v] = explode('=', $line, 2);
            $result[$k] = $v;
        }
    }

    return $result;
}

/**
 * @param array<string, string> $env
 */
function runCiGateEvaluator(array $env): int
{
    $script = dirname(__DIR__, 4) . '/scripts/ci/evaluate-ci-gate.sh';
    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];

    $proc = proc_open(['bash', $script], $descriptors, $pipes, null, $env);
    expect(is_resource($proc))->toBeTrue();

    fclose($pipes[0]);
    stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    stream_get_contents($pipes[2]);
    fclose($pipes[2]);

    return proc_close($proc);
}

test('CI path classifier triggers both backend and frontend gates on module manifest and permission changes', function (): void {
    expect(runChangeClassifier(['backend/app/module/system/module.php']))->toBe([
        'run_backend' => 'true',
        'run_frontend' => 'true',
        'run_docker' => 'false',
    ]);

    expect(runChangeClassifier(['backend/app/module/system/permissions.php']))->toBe([
        'run_backend' => 'true',
        'run_frontend' => 'true',
        'run_docker' => 'false',
    ]);

    expect(runChangeClassifier(['backend/app/common/log/SensitiveDataProcessor.php']))->toBe([
        'run_backend' => 'true',
        'run_frontend' => 'false',
        'run_docker' => 'false',
    ]);

    expect(runChangeClassifier(['frontend/src/components/ui/button.tsx']))->toBe([
        'run_backend' => 'false',
        'run_frontend' => 'true',
        'run_docker' => 'false',
    ]);

    expect(runChangeClassifier(['backend/Dockerfile']))->toBe([
        'run_backend' => 'true',
        'run_frontend' => 'false',
        'run_docker' => 'true',
    ]);
});

test('CI gate evaluator fails when changes job fails or a scheduled job is skipped, and passes only when all required/scheduled jobs succeed', function (): void {
    // Audit P1 #3 reproducer: changes failed, downstream skipped, openspec succeeded -> MUST FAIL
    expect(runCiGateEvaluator([
        'RES_CHANGES' => 'failure',
        'RES_OPENSPEC' => 'success',
        'NEED_BACKEND' => '',
        'RES_BACKEND' => 'skipped',
        'NEED_FRONTEND' => '',
        'RES_FRONTEND' => 'skipped',
        'NEED_DOCKER' => '',
        'RES_DOCKER' => 'skipped',
    ]))->not->toBe(0);

    // Scheduled job unexpectedly skipped -> MUST FAIL
    expect(runCiGateEvaluator([
        'RES_CHANGES' => 'success',
        'RES_OPENSPEC' => 'success',
        'NEED_BACKEND' => 'true',
        'RES_BACKEND' => 'skipped',
        'NEED_FRONTEND' => 'false',
        'RES_FRONTEND' => 'skipped',
        'NEED_DOCKER' => 'false',
        'RES_DOCKER' => 'skipped',
    ]))->not->toBe(0);

    // Valid backend-only PR where frontend/docker are legitimately skipped -> PASS
    expect(runCiGateEvaluator([
        'RES_CHANGES' => 'success',
        'RES_OPENSPEC' => 'success',
        'NEED_BACKEND' => 'true',
        'RES_BACKEND' => 'success',
        'NEED_FRONTEND' => 'false',
        'RES_FRONTEND' => 'skipped',
        'NEED_DOCKER' => 'false',
        'RES_DOCKER' => 'skipped',
    ]))->toBe(0);
});
