<?php

declare(strict_types=1);

namespace app\command;

use Phinx\Console\Command\Migrate;
use Symfony\Component\Console\Attribute\AsCommand;

/**
 * 数据库迁移命令（薄继承 Phinx 原生 Migrate，保留全部原生参数与行为）。
 */
#[AsCommand(name: 'db:migrate', description: '执行数据库迁移（Phinx Migrate）')]
final class DbMigrateCommand extends Migrate
{
    use PhinxConfigOptionTrait;

    protected function configure(): void
    {
        parent::configure();
        $this->registerPhinxConfigurationOption();
    }
}
