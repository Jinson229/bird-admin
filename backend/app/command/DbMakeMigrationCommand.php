<?php

declare(strict_types=1);

namespace app\command;

use Phinx\Console\Command\Create;
use Symfony\Component\Console\Attribute\AsCommand;

/**
 * 数据库迁移文件生成命令（薄继承 Phinx 原生 Create，保留全部原生参数与模板能力）。
 */
#[AsCommand(name: 'db:make-migration', description: '生成数据库迁移文件（Phinx Create）')]
final class DbMakeMigrationCommand extends Create
{
    use PhinxConfigOptionTrait;

    protected function configure(): void
    {
        parent::configure();
        $this->registerPhinxConfigurationOption();
    }
}
