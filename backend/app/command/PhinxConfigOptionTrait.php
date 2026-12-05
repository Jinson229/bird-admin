<?php

declare(strict_types=1);

namespace app\command;

use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;

/**
 * 为继承 Phinx 原生命令的 Webman Console 子类补挂 --configuration/-c 选项，
 * 并在未显式传参时默认定位项目根目录下的 phinx.php。
 */
trait PhinxConfigOptionTrait
{
    protected function registerPhinxConfigurationOption(): void
    {
        if (!$this->getDefinition()->hasOption('configuration')) {
            $this->addOption(
                '--configuration',
                '-c',
                InputOption::VALUE_REQUIRED,
                '指定 Phinx 配置文件路径（默认 backend/phinx.php）'
            );
        }
    }

    protected function locateConfigFile(InputInterface $input): string
    {
        $configured = $input->hasOption('configuration') ? $input->getOption('configuration') : null;
        if (!is_string($configured) || trim($configured) === '') {
            $defaultPath = base_path('phinx.php');
            if (is_file($defaultPath)) {
                return $defaultPath;
            }
        }

        return parent::locateConfigFile($input);
    }
}
