<?php

declare(strict_types=1);

use app\command\SseTestPushCommand;
use app\common\sse\SseNotifier;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

test('sse:test-push sends targeted, broadcast, demo=task, and demo=all notifications via SseNotifier', function (): void {
    /** @var list<array<string, mixed>> $published */
    $published = [];
    $notifier = new SseNotifier(
        publisher: static function (string $channel, string $message) use (&$published): void {
            /** @var array<string, mixed> $decoded */
            $decoded = json_decode($message, true, 512, JSON_THROW_ON_ERROR);
            $published[] = ['channel' => $channel, 'envelope' => $decoded];
        },
        channelOverride: 'bird:local:db0:cli12345:sse:dispatch',
    );

    $command = new SseTestPushCommand($notifier, static function (int $ms): void {});
    $tester = new CommandTester($command);

    // 1. 单条定向推送
    $exitCode = $tester->execute([
        '--user' => '7',
        '--level' => 'warning',
        '--title' => '配额预警',
        '--content' => '导出配额已使用 90%',
        '--category' => '系统预警',
        '--action-label' => '查看监控',
        '--action-to' => '/ops/server',
    ]);
    expect($exitCode)->toBe(Command::SUCCESS);
    expect($published)->toHaveCount(1);
    expect($published[0]['envelope']['target'])->toBe('user');
    expect($published[0]['envelope']['user_ids'])->toBe(['7']);
    expect($published[0]['envelope']['payload']['level'])->toBe('warning');

    // 2. 长任务进度演示模式（同一 id 推进后切换 success）
    $published = [];
    $exitTask = $tester->execute([
        '--user' => '7',
        '--demo' => 'task',
        '--interval-ms' => '0',
    ]);
    expect($exitTask)->toBe(Command::SUCCESS);
    expect($published)->toHaveCount(4);
    $taskId = $published[0]['envelope']['payload']['id'];
    expect($published[1]['envelope']['payload']['id'])->toBe($taskId);
    expect($published[2]['envelope']['payload']['progress'])->toBe(90);
    expect($published[3]['envelope']['payload']['id'])->toBe($taskId);
    expect($published[3]['envelope']['payload']['level'])->toBe('success');

    // 3. 全 5 级广播演示模式
    $published = [];
    $exitAll = $tester->execute([
        '--broadcast' => true,
        '--demo' => 'all',
        '--interval-ms' => '0',
    ]);
    expect($exitAll)->toBe(Command::SUCCESS);
    expect($published)->toHaveCount(5);
    expect(array_map(
        static fn(array $item): string => (string) $item['envelope']['payload']['level'],
        $published,
    ))->toBe(['info', 'success', 'progress', 'warning', 'alert']);
});

test('sse:test-push returns failure on missing target, conflicting targets, invalid level/progress, or unsafe action-to', function (): void {
    $notifier = new SseNotifier(
        publisher: static function (): void {},
        channelOverride: 'bird:test:sse',
    );
    $tester = new CommandTester(new SseTestPushCommand($notifier, static function (int $ms): void {}));

    expect($tester->execute([]))->toBe(Command::FAILURE);
    expect($tester->execute(['--user' => '1', '--broadcast' => true]))->toBe(Command::FAILURE);
    expect($tester->execute(['--user' => '1', '--level' => 'invalid']))->toBe(Command::FAILURE);
    expect($tester->execute(['--user' => '1', '--level' => 'progress', '--progress' => '150']))->toBe(Command::FAILURE);
    expect($tester->execute([
        '--user' => '1',
        '--level' => 'info',
        '--action-label' => 'Evil',
        '--action-to' => 'https://evil.example',
    ]))->toBe(Command::FAILURE);
    expect($tester->execute(['--user' => '1', '--demo' => 'unknown']))->toBe(Command::FAILURE);
});
