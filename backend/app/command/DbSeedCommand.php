<?php

declare(strict_types=1);

namespace app\command;

use Phinx\Console\Command\SeedRun;
use Symfony\Component\Console\Attribute\AsCommand;

/**
 * 数据库填充执行命令（薄继承 Phinx 原生 SeedRun，保留全部原生参数与行为）。
 */
#[AsCommand(name: 'db:seed', description: '执行数据库填充（Phinx SeedRun）')]
final class DbSeedCommand extends SeedRun
{
    use PhinxConfigOptionTrait;

    protected function configure(): void
    {
        parent::configure();
        $this->registerPhinxConfigurationOption();
    }
}
