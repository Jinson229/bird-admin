<?php

declare(strict_types=1);

namespace app\command;

use Phinx\Console\Command\Status;
use Symfony\Component\Console\Attribute\AsCommand;

/**
 * 数据库迁移状态查询命令（薄继承 Phinx 原生 Status，以 db:status 避免与 Webman 内置 status 冲突）。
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
}
