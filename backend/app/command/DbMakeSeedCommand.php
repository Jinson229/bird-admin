<?php

declare(strict_types=1);

namespace app\command;

use InvalidArgumentException;
use Phinx\Console\Command\SeedCreate;
use Phinx\Util\Util;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * 保留 Phinx 填充模板能力，所有目录选择方式都执行全站类名唯一性校验。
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

    protected function getSeedPath(InputInterface $input, OutputInterface $output): string
    {
        $path = parent::getSeedPath($input, $output);
        $className = (string) $input->getArgument('name');
        $allPaths = array_values(array_unique(array_merge(
            $this->getBasePhinxConfig()->getSeedPaths(),
            $this->getConfig()->getSeedPaths(),
            [$path]
        )));
        foreach (Util::getFiles($allPaths) as $file) {
            if (Util::isValidSeedFileName(basename($file))
                && strcasecmp(pathinfo($file, PATHINFO_FILENAME), $className) === 0) {
                throw new InvalidArgumentException(sprintf(
                    'The seed class "%s" already exists in "%s". Seed class names must be globally unique across all modules.',
                    $className,
                    dirname($file)
                ));
            }
        }

        return $path;
    }
}
