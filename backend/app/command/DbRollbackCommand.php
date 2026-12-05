<?php

declare(strict_types=1);

namespace app\command;

use Phinx\Console\Command\Rollback;
use Symfony\Component\Console\Attribute\AsCommand;

/**
 * 数据库迁移回滚命令（薄继承 Phinx 原生 Rollback，保留全部原生参数与行为）。
 */
#[AsCommand(name: 'db:rollback', description: '回滚数据库迁移（Phinx Rollback）')]
final class DbRollbackCommand extends Rollback
{
    use PhinxConfigOptionTrait;

    protected function configure(): void
    {
        parent::configure();
        $this->registerPhinxConfigurationOption();
    }
}
