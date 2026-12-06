<?php

declare(strict_types=1);

namespace app\module\system\command;

use app\module\system\service\SystemDefaultsInitializer;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Throwable;

/**
 * 系统默认基础主数据初始化命令（php webman system:init-defaults）。
 * 幂等创建默认根部门并自动同步全部模块菜单权限树，作为后续一键安装引导向导的核心步骤。
 */
#[AsCommand(name: 'system:init-defaults', description: '幂等初始化默认根部门并自动同步全模块路由权限菜单树')]
final class InitDefaultsCommand extends Command
{
    private ?SystemDefaultsInitializer $initializer;

    public function __construct(?SystemDefaultsInitializer $initializer = null)
    {
        parent::__construct();
        $this->initializer = $initializer;
    }

    protected function configure(): void
    {
        $this
            ->addOption(
                'root-dept',
                null,
                InputOption::VALUE_REQUIRED,
                '默认根部门名称（仅当尚无根部门时生效）',
                SystemDefaultsInitializer::DEFAULT_ROOT_DEPT_NAME
            )
            ->addOption(
                'reset-menus',
                null,
                InputOption::VALUE_NONE,
                '同时将已存在模块菜单的展示属性、层级与启用状态重置回模块清单默认值'
            );
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $rawRootName = $input->getOption('root-dept');
        $rootName = is_string($rawRootName) ? trim($rawRootName) : SystemDefaultsInitializer::DEFAULT_ROOT_DEPT_NAME;
        if ($rootName === '' || mb_strlen($rootName) > 64) {
            $output->writeln('<error>Invalid --root-dept value: must be between 1 and 64 characters.</error>');

            return self::FAILURE;
        }

        $resetMenus = (bool) $input->getOption('reset-menus');
        $initializer = $this->initializer ?? new SystemDefaultsInitializer();

        try {
            $deptResult = $initializer->ensureDefaultRootDept($rootName);
            $menuStats = $initializer->syncModuleMenus($resetMenus);
        } catch (Throwable $e) {
            $output->writeln(sprintf('<error>Failed to initialize system defaults: %s</error>', $e->getMessage()));

            return self::FAILURE;
        }

        $output->writeln(sprintf(
            '<info>Root department %s (id=%d, name=%s).</info>',
            $deptResult['status'],
            $deptResult['id'],
            $deptResult['name']
        ));
        $output->writeln(sprintf(
            '<info>Synced module menus: created=%d, updated=%d, skipped=%d.</info>',
            $menuStats['created'],
            $menuStats['updated'],
            $menuStats['skipped']
        ));

        return self::SUCCESS;
    }
}
