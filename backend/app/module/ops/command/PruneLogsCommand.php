<?php

declare(strict_types=1);

namespace app\module\ops\command;

use app\common\http\JsonSerializer;
use app\module\ops\table\LoginLogTable;
use app\module\ops\table\OperationLogTable;
use DateInterval;
use DateTimeImmutable;
use DateTimeZone;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * 分块清理过期审计日志控制台命令：
 * 按 created_at 截止时间逐块删除过期记录，支持 --dry-run 演练与 --type 选择，防长事务锁表与 OOM。
 */
#[AsCommand(
    name: 'ops:prune-logs',
    description: 'Prune expired ops login and operation audit logs in safe chunks.'
)]
final class PruneLogsCommand extends Command
{
    public const int MIN_DAYS = 1;

    public const int MAX_DAYS = 3650;

    public const int MIN_CHUNK = 100;

    public const int MAX_CHUNK = 10000;

    /** @var list<string> */
    private const array ALLOWED_TYPES = ['all', 'login', 'operation'];

    protected function configure(): void
    {
        $this
            ->addOption('days', null, InputOption::VALUE_REQUIRED, 'Retention days (1..3650)', '90')
            ->addOption('chunk', null, InputOption::VALUE_REQUIRED, 'Chunk batch size (100..10000)', '1000')
            ->addOption('type', null, InputOption::VALUE_REQUIRED, 'Log type: all|login|operation', 'all')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Count expired records without deleting');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $rawDays = $input->getOption('days');
        $days = self::parseStrictInt($rawDays);
        if ($days === null || $days < self::MIN_DAYS || $days > self::MAX_DAYS) {
            $output->writeln(sprintf(
                '<error>Invalid --days value. Must be an integer between %d and %d.</error>',
                self::MIN_DAYS,
                self::MAX_DAYS
            ));

            return self::FAILURE;
        }

        $rawChunk = $input->getOption('chunk');
        $chunk = self::parseStrictInt($rawChunk);
        if ($chunk === null || $chunk < self::MIN_CHUNK || $chunk > self::MAX_CHUNK) {
            $output->writeln(sprintf(
                '<error>Invalid --chunk value. Must be an integer between %d and %d.</error>',
                self::MIN_CHUNK,
                self::MAX_CHUNK
            ));

            return self::FAILURE;
        }

        $rawType = $input->getOption('type');
        $type = is_string($rawType) ? strtolower(trim($rawType)) : '';
        if (!in_array($type, self::ALLOWED_TYPES, true)) {
            $output->writeln('<error>Invalid --type value. Allowed values: all, login, operation.</error>');

            return self::FAILURE;
        }

        $dryRun = $input->getOption('dry-run') === true;
        $cutoff = (new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)))
            ->sub(new DateInterval('P' . $days . 'D'))
            ->format('Y-m-d H:i:s');

        $loginAffected = 0;
        $operationAffected = 0;

        if ($type === 'all' || $type === 'login') {
            $loginAffected = $dryRun
                ? LoginLogTable::countOlderThan($cutoff)
                : LoginLogTable::deleteOlderThanInChunks($cutoff, $chunk);
        }

        if ($type === 'all' || $type === 'operation') {
            $operationAffected = $dryRun
                ? OperationLogTable::countOlderThan($cutoff)
                : OperationLogTable::deleteOlderThanInChunks($cutoff, $chunk);
        }

        $mode = $dryRun ? 'DRY-RUN' : 'PRUNED';
        $output->writeln(sprintf(
            '<info>[%s] cutoff=%s days=%d chunk=%d type=%s login_logs=%d operation_logs=%d</info>',
            $mode,
            $cutoff,
            $days,
            $chunk,
            $type,
            $loginAffected,
            $operationAffected
        ));

        return self::SUCCESS;
    }

    private static function parseStrictInt(mixed $raw): ?int
    {
        if (is_int($raw)) {
            return $raw;
        }
        if (is_string($raw) && preg_match('/^\d+$/', trim($raw)) === 1) {
            return (int) trim($raw);
        }

        return null;
    }
}
