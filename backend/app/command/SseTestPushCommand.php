<?php

declare(strict_types=1);

namespace app\command;

use app\common\sse\SseNotifier;
use InvalidArgumentException;
use support\Container;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Throwable;

/**
 * 本地开发联调专用 SSE 推送命令（仅限 CLI 执行，不暴露调试 HTTP 端点）：
 * 支持定向用户或全员广播推送 5 种级别消息，以及 --demo=task（长任务进度演进）与 --demo=all（全级别折叠演示）。
 */
#[AsCommand(name: 'sse:test-push', description: '向在线 SSE 客户端推送测试通知或演示多级通知场景')]
final class SseTestPushCommand extends Command
{
    private ?SseNotifier $notifier;

    /** @var callable(int): void */
    private $sleeper;

    /**
     * @param (callable(int): void)|null $sleeper 可选注入毫秒等待函数（测试时传空实现避免真实休眠）
     */
    public function __construct(
        ?SseNotifier $notifier = null,
        ?callable $sleeper = null,
    ) {
        parent::__construct();
        $this->notifier = $notifier;
        $this->sleeper = $sleeper ?? static function (int $milliseconds): void {
            if ($milliseconds > 0) {
                usleep($milliseconds * 1000);
            }
        };
    }

    protected function configure(): void
    {
        $this
            ->addOption('user', 'u', InputOption::VALUE_OPTIONAL, '目标用户 ID（支持英文逗号分隔多个 ID）')
            ->addOption('broadcast', 'b', InputOption::VALUE_NONE, '向当前部署全部在线连接广播')
            ->addOption('level', 'l', InputOption::VALUE_OPTIONAL, '通知级别：info|success|progress|warning|alert', 'info')
            ->addOption('title', 't', InputOption::VALUE_OPTIONAL, '通知标题', '测试实时通知')
            ->addOption('content', 'c', InputOption::VALUE_OPTIONAL, '通知正文内容', '这是一条来自 sse:test-push 的实时推送消息。')
            ->addOption('category', null, InputOption::VALUE_OPTIONAL, '可选业务来源标签（如 异步任务 / SPI 广告）')
            ->addOption('topic', null, InputOption::VALUE_OPTIONAL, '可选业务订阅主题（如 spi.ad.media）')
            ->addOption('id', null, InputOption::VALUE_OPTIONAL, '可选稳定消息 ID（用于原地刷新）')
            ->addOption('duration', null, InputOption::VALUE_OPTIONAL, '自动消失毫秒数（仅 info/success，1000..60000）')
            ->addOption('progress', null, InputOption::VALUE_OPTIONAL, '进度百分比（仅 progress，0..100）')
            ->addOption('action-label', null, InputOption::VALUE_OPTIONAL, '可选站内动作按钮文案')
            ->addOption('action-to', null, InputOption::VALUE_OPTIONAL, '可选站内安全跳转路径（须单斜杠开头）')
            ->addOption('demo', null, InputOption::VALUE_OPTIONAL, '演示模式：task（长任务进度推进）或 all（全 5 级堆栈折叠演示）')
            ->addOption('interval-ms', null, InputOption::VALUE_OPTIONAL, '演示模式帧间隔毫秒数', '700');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $broadcast = (bool) $input->getOption('broadcast');
        $userIds = $this->parseUserIds($input->getOption('user'));

        if (!$broadcast && $userIds === []) {
            $output->writeln('<error>必须指定 --user=<id> 或 --broadcast 作为推送目标。</error>');

            return Command::FAILURE;
        }
        if ($broadcast && $userIds !== []) {
            $output->writeln('<error>--user 与 --broadcast 不能同时指定。</error>');

            return Command::FAILURE;
        }

        $demo = $this->optionalString($input->getOption('demo'));
        $intervalMs = $this->parseNonNegativeInt($input->getOption('interval-ms'), 'interval-ms', 700);
        if ($intervalMs === null) {
            $output->writeln('<error>--interval-ms 必须为非负整数。</error>');

            return Command::FAILURE;
        }

        $notifier = $this->resolveNotifier();

        try {
            if ($demo !== null) {
                return $this->runDemoMode($demo, $broadcast, $userIds, $intervalMs, $notifier, $output);
            }

            $payload = $this->buildSinglePayload($input);
            $sent = $this->dispatch($notifier, $broadcast, $userIds, $payload);

            $output->writeln(sprintf(
                '<info>已发送 SSE 通知</info> channel=%s target=%s id=%s level=%s',
                $notifier->channel(),
                $broadcast ? 'broadcast' : implode(',', $userIds),
                $sent['id'],
                $sent['level'],
            ));

            return Command::SUCCESS;
        } catch (InvalidArgumentException $e) {
            $output->writeln('<error>参数校验失败：' . $e->getMessage() . '</error>');

            return Command::FAILURE;
        } catch (Throwable $e) {
            $output->writeln('<error>SSE 推送失败：' . $e->getMessage() . '</error>');

            return Command::FAILURE;
        }
    }

    /**
     * @param list<string> $userIds
     */
    private function runDemoMode(
        string $demo,
        bool $broadcast,
        array $userIds,
        int $intervalMs,
        SseNotifier $notifier,
        OutputInterface $output,
    ): int {
        $normalizedDemo = strtolower($demo);
        if ($normalizedDemo === 'task') {
            $taskId = 'demo-task-' . bin2hex(random_bytes(4));
            $steps = [
                [
                    'id' => $taskId,
                    'level' => 'progress',
                    'title' => '报表导出任务执行中',
                    'content' => '正在准备导出数据（15%）...',
                    'category' => '异步任务',
                    'topic' => 'async.export',
                    'progress' => 15,
                ],
                [
                    'id' => $taskId,
                    'level' => 'progress',
                    'title' => '报表导出任务执行中',
                    'content' => '正在写入导出文件（60%）...',
                    'category' => '异步任务',
                    'topic' => 'async.export',
                    'progress' => 60,
                ],
                [
                    'id' => $taskId,
                    'level' => 'progress',
                    'title' => '报表导出任务执行中',
                    'content' => '正在上传归档（90%）...',
                    'category' => '异步任务',
                    'topic' => 'async.export',
                    'progress' => 90,
                ],
                [
                    'id' => $taskId,
                    'level' => 'success',
                    'title' => '报表导出已完成',
                    'content' => '共导出 12,480 条记录，点击查看任务记录。',
                    'category' => '异步任务',
                    'topic' => 'async.export',
                    'duration_ms' => 6000,
                    'action' => ['label' => '查看操作日志', 'to' => '/ops/operation-logs'],
                ],
            ];

            foreach ($steps as $index => $step) {
                $this->dispatch($notifier, $broadcast, $userIds, $step);
                if ($index < count($steps) - 1) {
                    ($this->sleeper)($intervalMs);
                }
            }

            $output->writeln(sprintf('<info>已完成 task 演示推送</info> channel=%s task_id=%s steps=%d', $notifier->channel(), $taskId, count($steps)));

            return Command::SUCCESS;
        }

        if ($normalizedDemo === 'all') {
            $messages = [
                [
                    'level' => 'info',
                    'title' => 'SPI 广告媒体订阅同步',
                    'content' => '广告主渠道 A 新增 8 条转化回传记录。',
                    'category' => 'SPI 广告',
                    'topic' => 'spi.ad.media',
                    'duration_ms' => 8000,
                ],
                [
                    'level' => 'success',
                    'title' => '批量导入成功',
                    'content' => '管理员角色权限已全部同步生效。',
                    'category' => '异步任务',
                    'duration_ms' => 8000,
                ],
                [
                    'id' => 'demo-all-progress',
                    'level' => 'progress',
                    'title' => '日志归档压缩中',
                    'content' => '已完成 45%，请稍候...',
                    'category' => '异步任务',
                    'progress' => 45,
                ],
                [
                    'level' => 'warning',
                    'title' => '队列积压预警',
                    'content' => '当前导出队列待处理任务超过 50 条，请关注消费速率。',
                    'category' => '系统预警',
                    'action' => ['label' => '查看服务监控', 'to' => '/ops/server'],
                ],
                [
                    'level' => 'alert',
                    'title' => '任务失败警报',
                    'content' => '定时对账任务连续失败 3 次，请立即核查异常日志！',
                    'category' => '系统警报',
                    'action' => ['label' => '排查日志', 'to' => '/ops/operation-logs'],
                ],
            ];

            foreach ($messages as $index => $message) {
                $this->dispatch($notifier, $broadcast, $userIds, $message);
                if ($index < count($messages) - 1) {
                    ($this->sleeper)(min($intervalMs, 300));
                }
            }

            $output->writeln(sprintf('<info>已完成 all 全级别演示推送</info> channel=%s count=%d', $notifier->channel(), count($messages)));

            return Command::SUCCESS;
        }

        throw new InvalidArgumentException('Unsupported --demo mode: ' . $demo . ' (expected task or all).');
    }

    /**
     * @return array<string, mixed>
     */
    private function buildSinglePayload(InputInterface $input): array
    {
        $payload = [
            'level' => $this->optionalString($input->getOption('level')) ?? 'info',
            'title' => $this->optionalString($input->getOption('title')) ?? '',
            'content' => $this->optionalString($input->getOption('content')) ?? '',
        ];

        $id = $this->optionalString($input->getOption('id'));
        if ($id !== null) {
            $payload['id'] = $id;
        }

        $category = $this->optionalString($input->getOption('category'));
        if ($category !== null) {
            $payload['category'] = $category;
        }

        $topic = $this->optionalString($input->getOption('topic'));
        if ($topic !== null) {
            $payload['topic'] = $topic;
        }

        $rawDuration = $this->optionalString($input->getOption('duration'));
        if ($rawDuration !== null) {
            $parsedDuration = filter_var($rawDuration, FILTER_VALIDATE_INT);
            if ($parsedDuration === false) {
                throw new InvalidArgumentException('Invalid --duration option: must be an integer.');
            }
            $payload['duration_ms'] = $parsedDuration;
        }

        $rawProgress = $this->optionalString($input->getOption('progress'));
        if ($rawProgress !== null) {
            if (!is_numeric($rawProgress)) {
                throw new InvalidArgumentException('Invalid --progress option: must be numeric 0..100.');
            }
            $payload['progress'] = str_contains($rawProgress, '.') ? (float) $rawProgress : (int) $rawProgress;
        }

        $actionLabel = $this->optionalString($input->getOption('action-label'));
        $actionTo = $this->optionalString($input->getOption('action-to'));
        if ($actionLabel !== null || $actionTo !== null) {
            $payload['action'] = [
                'label' => $actionLabel ?? '',
                'to' => $actionTo ?? '',
            ];
        }

        return $payload;
    }

    /**
     * @param list<string> $userIds
     * @param array<string, mixed> $payload
     * @return array{id: string, level: string}
     */
    private function dispatch(SseNotifier $notifier, bool $broadcast, array $userIds, array $payload): array
    {
        if ($broadcast) {
            return $notifier->broadcast($payload, true);
        }
        if (count($userIds) === 1) {
            return $notifier->pushToUser($userIds[0], $payload, true);
        }

        return $notifier->pushToUsers($userIds, $payload, true);
    }

    /**
     * @return list<string>
     */
    private function parseUserIds(mixed $raw): array
    {
        if (!is_string($raw) || trim($raw) === '') {
            return [];
        }

        $ids = [];
        foreach (explode(',', $raw) as $part) {
            $trimmed = trim($part);
            if ($trimmed !== '') {
                $ids[] = $trimmed;
            }
        }

        return array_values(array_unique($ids));
    }

    private function optionalString(mixed $raw): ?string
    {
        if (!is_string($raw)) {
            return null;
        }
        $trimmed = trim($raw);

        return $trimmed !== '' ? $trimmed : null;
    }

    private function parseNonNegativeInt(mixed $raw, string $name, int $default): ?int
    {
        if ($raw === null || $raw === '') {
            return $default;
        }
        if (!is_string($raw) && !is_int($raw)) {
            return null;
        }
        $filtered = filter_var($raw, FILTER_VALIDATE_INT);
        if ($filtered === false || $filtered < 0) {
            return null;
        }

        return $filtered;
    }

    private function resolveNotifier(): SseNotifier
    {
        if ($this->notifier !== null) {
            return $this->notifier;
        }

        /** @var SseNotifier $resolved */
        $resolved = Container::get(SseNotifier::class);

        return $resolved;
    }
}
