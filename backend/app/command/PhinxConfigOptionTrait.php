<?php

declare(strict_types=1);

namespace app\command;

use app\common\module\ModuleRegistry;
use InvalidArgumentException;
use Phinx\Config\Config as PhinxConfig;
use Phinx\Config\ConfigInterface;
use Phinx\Migration\Manager as PhinxManager;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * 为继承 Phinx 原生命令的 Webman Console 子类统一补挂：
 * 1. --configuration/-c（未显式传参时默认定位项目根目录 backend/phinx.php）；
 * 2. --module（按模块隔离执行迁移、回滚、状态查询、填充或模板生成）。
 *
 * 复用安全保障：
 * - 保存基线全站配置 $basePhinxConfig，每次 bootstrap() 都从基线重新计算配置；
 * - 每次 bootstrap() 重建全新 Manager，
 *   彻底避免同一命令实例多次执行（全站 -> --module 或切换模块）时沿用旧 Manager 缓存突破回滚隔离。
 */
trait PhinxConfigOptionTrait
{
    private ?PhinxConfig $basePhinxConfig = null;

    private bool $applyingInternalScopedConfig = false;

    private ?ModuleRegistry $moduleRegistryOverride = null;

    /**
     * 仅供测试注入隔离的 ModuleRegistry（例如临时新模块夹具）。
     */
    public function setModuleRegistry(?ModuleRegistry $registry): void
    {
        $this->moduleRegistryOverride = $registry;
    }

    public function setConfig(ConfigInterface $config): static
    {
        if (!$this->applyingInternalScopedConfig && $config instanceof PhinxConfig) {
            $this->basePhinxConfig = clone $config;
        }

        return parent::setConfig($config);
    }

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

        if (!$this->getDefinition()->hasOption('module')) {
            $this->addOption(
                '--module',
                null,
                InputOption::VALUE_REQUIRED,
                '按模块隔离执行迁移/回滚/状态/填充/生成（例如 --module=ops），不传则覆盖全部已注册模块'
            );
        }
    }

    public function bootstrap(InputInterface $input, OutputInterface $output): void
    {
        if ($this->basePhinxConfig === null) {
            if (!$this->hasConfig()) {
                $this->loadConfig($input, $output);
            }
            $loaded = $this->getConfig();
            if ($loaded instanceof PhinxConfig) {
                $this->basePhinxConfig = clone $loaded;
            }
        }

        $baseConfig = $this->basePhinxConfig ?? $this->getConfig();
        $rawModule = $input->hasOption('module') ? $input->getOption('module') : null;
        $targetConfig = (is_string($rawModule) && trim($rawModule) !== '')
            ? $this->buildModuleScopedPhinxConfig($baseConfig, trim($rawModule))
            : ($baseConfig instanceof PhinxConfig ? clone $baseConfig : $baseConfig);

        $this->applyingInternalScopedConfig = true;
        try {
            $this->setConfig($targetConfig);
        } finally {
            $this->applyingInternalScopedConfig = false;
        }

        // 显式重建全新 Phinx Manager（零缓存残留），彻底避免同一命令实例多次执行时沿用旧 Manager 突破回滚隔离
        $freshManager = new PhinxManager($targetConfig, $input, $output);
        if ($input->hasParameterOption('--no-info')) {
            $freshManager->setVerbosityLevel(OutputInterface::VERBOSITY_VERBOSE);
        } else {
            $freshManager->setVerbosityLevel($this->verbosityLevel);
        }
        $container = $targetConfig->getContainer();
        if ($container !== null) {
            $freshManager->setContainer($container);
        }
        $this->setManager($freshManager);

        parent::bootstrap($input, $output);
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

    protected function getBasePhinxConfig(): ConfigInterface
    {
        return $this->basePhinxConfig ?? $this->getConfig();
    }

    /**
     * 按命令职责分别校验目标模块的 migrations / seeds 目录，并为新模块首次生成自动创建目录。
     */
    private function buildModuleScopedPhinxConfig(ConfigInterface $baseConfig, string $moduleName): PhinxConfig
    {
        if (!$baseConfig instanceof PhinxConfig) {
            throw new InvalidArgumentException('Phinx configuration must be an instance of Phinx\\Config\\Config.');
        }

        $registry = $this->resolveModuleRegistryForPhinx();
        $moduleDir = $registry->moduleDirectory($moduleName);
        $migrationPath = $registry->moduleMigrationPath($moduleName);
        $seedPath = $registry->moduleSeedPath($moduleName);

        if ($this instanceof DbMakeMigrationCommand) {
            $migrationPath ??= $moduleDir . '/database/migrations';
            self::ensureDirectoryExists($migrationPath);
            $seedPath ??= $moduleDir . '/database/seeds';
        } elseif ($this instanceof DbMakeSeedCommand) {
            $seedPath ??= $moduleDir . '/database/seeds';
            self::ensureDirectoryExists($seedPath);
            $migrationPath ??= $moduleDir . '/database/migrations';
        } elseif ($this instanceof DbSeedCommand) {
            // 仅声明 seeds 的模块允许执行 db:seed --module，不强求声明 migrations
            if ($seedPath === null) {
                throw new InvalidArgumentException(sprintf(
                    'Module "%s" does not declare a "seeds" directory in its module.php.',
                    $moduleName
                ));
            }
        } else {
            // db:migrate / db:rollback / db:status 仅校验 migrations 目录，不强求声明 seeds
            if ($migrationPath === null) {
                throw new InvalidArgumentException(sprintf(
                    'Module "%s" does not declare a "migrations" directory in its module.php.',
                    $moduleName
                ));
            }
        }

        $scopedConfig = clone $baseConfig;
        $scopedConfig['paths'] = [
            'migrations' => $migrationPath !== null ? [$migrationPath] : [],
            'seeds' => $seedPath !== null ? [$seedPath] : [],
        ];

        return $scopedConfig;
    }

    private static function ensureDirectoryExists(string $dir): void
    {
        if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
            throw new InvalidArgumentException(sprintf('Failed to create directory "%s".', $dir));
        }
    }

    private function resolveModuleRegistryForPhinx(): ModuleRegistry
    {
        if ($this->moduleRegistryOverride !== null) {
            return $this->moduleRegistryOverride;
        }

        $registry = ModuleRegistry::instance();
        if (!$registry->isBooted()) {
            $moduleDir = function_exists('app_path')
                ? app_path('module')
                : dirname(__DIR__) . '/module';
            if (is_dir($moduleDir)) {
                $registry->loadFromDirectory($moduleDir);
            }
        }

        return $registry;
    }
}
