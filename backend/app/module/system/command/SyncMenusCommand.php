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
 * 全模块路由权限菜单自动同步命令（php webman system:sync-menus [--reset]）。
 * 从 ModuleRegistry 聚合所有模块的 menus 显式声明并幂等同步至 sys_menu，消除人工手工录入菜单与权限码。
 */
#[AsCommand(name: 'system:sync-menus', description: '从已注册模块清单自动生成或幂等同步动态菜单与权限节点')]
final class SyncMenusCommand extends Command
{
    private ?SystemDefaultsInitializer $initializer;

    public function __construct(?SystemDefaultsInitializer $initializer = null)
    {
        parent::__construct();
        $this->initializer = $initializer;
    }

    protected function configure(): void
    {
        $this->addOption(
            'reset',
            null,
            InputOption::VALUE_NONE,
            '将所有模块声明菜单的标题、图标、排序、显隐、父层级及启用状态一并重置回模块清单默认值'
        );
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $reset = (bool) $input->getOption('reset');
        $initializer = $this->initializer ?? new SystemDefaultsInitializer();

        try {
            $stats = $initializer->syncModuleMenus($reset);
        } catch (Throwable $e) {
            $output->writeln(sprintf('<error>Menu synchronization rolled back due to conflict: %s</error>', $e->getMessage()));

            return self::FAILURE;
        }

        $modeLabel = $reset ? 'reset' : 'preserve-custom-display';
        $output->writeln(sprintf(
            '<info>Synced module menus (%s): created=%d, updated=%d, skipped=%d.</info>',
            $modeLabel,
            $stats['created'],
            $stats['updated'],
            $stats['skipped']
        ));

        return self::SUCCESS;
    }
}
