<?php

declare(strict_types=1);

namespace app\command;

use Phinx\Console\Command\SeedCreate;
use Symfony\Component\Console\Attribute\AsCommand;

/**
 * 数据库填充文件生成命令（薄继承 Phinx 原生 SeedCreate，保留全部原生参数与模板能力）。
 */
#[AsCommand(name: 'db:make-seed', description: '生成数据库填充文件（Phinx SeedCreate）')]
final class DbMakeSeedCommand extends SeedCreate
{
    use PhinxConfigOptionTrait;

    protected function configure(): void
    {
        parent::configure();
        $this->registerPhinxConfigurationOption();
    }
}
