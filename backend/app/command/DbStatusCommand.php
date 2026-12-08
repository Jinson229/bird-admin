<?php

declare(strict_types=1);

namespace app\command;

use Phinx\Console\Command\Status;
use Phinx\Util\Util;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * 数据库迁移状态命令（薄继承 Phinx 原生 Status，保留全部原生参数；
 * 传入 --module 时通过对比全站其他模块目录排除他模块正常版本，同时精准检测并上报缺失迁移文件返回 CODE_STATUS_MISSING）。
 */
#[AsCommand(name: 'db:status', description: '查看数据库迁移状态（Phinx Status）')]
final class DbStatusCommand extends Status
{
    use PhinxConfigOptionTrait;

    protected function configure(): void
    {
        parent::configure();
        $this->registerPhinxConfigurationOption();
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $rawModule = $input->hasOption('module') ? $input->getOption('module') : null;
        if (!is_string($rawModule) || trim($rawModule) === '') {
            return parent::execute($input, $output);
        }

        $moduleName = trim($rawModule);
        $this->bootstrap($input, $output);

        $environment = $input->getOption('environment');
        $format = $input->getOption('format');
        $envName = is_string($environment) && trim($environment) !== ''
            ? trim($environment)
            : $this->getConfig()->getDefaultEnvironment();

        $output->writeln('<info>using environment</info> ' . $envName, $this->verbosityLevel);
        $output->writeln('<info>using module</info> ' . $moduleName, $this->verbosityLevel);

        $manager = $this->getManager();
        $migrations = $manager->getMigrations($envName);
        $executed = $manager->getEnvironment($envName)->getVersionLog();

        // 收集其他有效模块与全局兜底目录中磁盘上真实存在的迁移版本，区分“他模块正常版本”与“缺失迁移文件”
        $targetDirs = array_map(
            static fn(string $p): string => realpath($p) ?: $p,
            Util::globAll($this->getConfig()->getMigrationPaths())
        );
        $otherModuleVersions = self::collectVersionsOutsideTargetDirs(
            Util::globAll($this->getBasePhinxConfig()->getMigrationPaths()),
            $targetDirs
        );

        $rows = [];
        $hasDown = false;
        $hasMissing = false;

        foreach ($migrations as $version => $migration) {
            if (isset($executed[$version])) {
                $rows[(string) $version] = [
                    'status' => 'up',
                    'id' => (string) $version,
                    'started' => (string) ($executed[$version]['start_time'] ?? ''),
                    'finished' => (string) ($executed[$version]['end_time'] ?? ''),
                    'name' => $migration->getName(),
                    'missing' => false,
                ];
            } else {
                $hasDown = true;
                $rows[(string) $version] = [
                    'status' => 'down',
                    'id' => (string) $version,
                    'started' => '',
                    'finished' => '',
                    'name' => $migration->getName(),
                    'missing' => false,
                ];
            }
        }

        foreach ($executed as $version => $entry) {
            $verKey = (string) $version;
            if (isset($rows[$verKey]) || isset($otherModuleVersions[$verKey])) {
                continue;
            }

            // 该已执行记录既不在本模块目录、也不在其他任何有效模块目录 -> 缺失迁移文件，必须告警并返回 CODE_STATUS_MISSING
            $hasMissing = true;
            $rows[$verKey] = [
                'status' => 'up',
                'id' => $verKey,
                'started' => (string) ($entry['start_time'] ?? ''),
                'finished' => (string) ($entry['end_time'] ?? ''),
                'name' => (string) ($entry['migration_name'] ?? ''),
                'missing' => true,
            ];
        }

        ksort($rows);
        $orderedRows = array_values($rows);

        if (is_string($format) && strtolower(trim($format)) === 'json') {
            $output->writeln((string) json_encode([
                'module' => $moduleName,
                'environment' => $envName,
                'has_missing' => $hasMissing,
                'has_down' => $hasDown,
                'migrations' => $orderedRows,
            ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        } else {
            $output->writeln('');
            $output->writeln(' Status  [Migration ID]  Started              Finished             Migration Name');
            $output->writeln('----------------------------------------------------------------------------------');
            if ($orderedRows === []) {
                $output->writeln(' (no migrations found for module)');
            } else {
                foreach ($orderedRows as $row) {
                    $suffix = $row['missing'] ? '  ** MISSING MIGRATION FILE **' : '';
                    $output->writeln(sprintf(
                        ' %6s  %-14s  %-19s  %-19s  %s%s',
                        $row['status'],
                        $row['id'],
                        $row['started'],
                        $row['finished'],
                        $row['name'],
                        $suffix
                    ));
                }
            }
        }

        if ($hasMissing) {
            return self::CODE_STATUS_MISSING;
        }

        return $hasDown ? self::CODE_STATUS_DOWN : self::CODE_SUCCESS;
    }

    /**
     * @param list<string> $allDirs
     * @param list<string> $targetDirs
     * @return array<int, true>
     */
    private static function collectVersionsOutsideTargetDirs(array $allDirs, array $targetDirs): array
    {
        $versions = [];
        foreach ($allDirs as $dir) {
            $resolved = realpath($dir) ?: $dir;
            if (in_array($resolved, $targetDirs, true)) {
                continue;
            }
            $files = glob($dir . DIRECTORY_SEPARATOR . '*.php');
            if (!is_array($files)) {
                continue;
            }
            foreach ($files as $file) {
                if (Util::isValidMigrationFileName(basename($file))) {
                    $versions[Util::getVersionFromFileName(basename($file))] = true;
                }
            }
        }

        return $versions;
    }
}
