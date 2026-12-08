<?php

declare(strict_types=1);

namespace app\command;

use DateTimeImmutable;
use DateTimeZone;
use InvalidArgumentException;
use ParseError;
use Phinx\Config\Config;
use Phinx\Config\NamespaceAwareInterface;
use Phinx\Console\Command\Create;
use Phinx\Util\Util;
use RuntimeException;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * 保留 Phinx 模板、样式和创建回调，在所有生成模式下先分配全站唯一的版本和类名。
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

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $this->bootstrap($input, $output);

        // get the migration path from the config
        $path = $this->getMigrationPath($input, $output);

        if (!file_exists($path)) {
            /** @var \Symfony\Component\Console\Helper\QuestionHelper $helper */
            $helper = $this->getHelper('question');
            $question = $this->getCreateMigrationDirectoryQuestion();

            if ($helper->ask($input, $output, $question)) {
                mkdir($path, 0755, true);
            }
        }

        $this->verifyMigrationDirectory($path);

        $config = $this->getConfig();
        $namespace = $config instanceof NamespaceAwareInterface ? $config->getMigrationNamespaceByPath($path) : null;

        $path = realpath($path);
        /** @var string|null $requestedName */
        $requestedName = $input->getArgument('name');
        if ($requestedName !== null) {
            self::validateClassName($requestedName);
        }

        // All modes check every configured directory and the actual write path before rendering.
        $allPaths = array_values(array_unique(array_merge(
            $this->getBasePhinxConfig()->getMigrationPaths(),
            $config->getMigrationPaths(),
            [$path]
        )));
        $occupied = self::collectExistingVersions($allPaths);
        $timestamp = Util::getCurrentTimestamp();
        $className = $requestedName;
        do {
            $className = $requestedName ?? 'V' . $timestamp;
            if (!isset($occupied[(int) $timestamp]) && $this->isGloballyUniqueClassName($className, $allPaths)) {
                break;
            }
            if ($requestedName !== null && !$this->isGloballyUniqueClassName($className, $allPaths)) {
                throw new InvalidArgumentException(sprintf(
                    'The migration class name "%s" already exists. Migration class names must be globally unique across all modules.',
                    $className
                ));
            }
            $timestamp = self::nextUniqueVersion($timestamp, $occupied);
        } while (true);
        $className = $requestedName;

        if ($className === null) {
            $className = 'V' . $timestamp;
            $fileName = '';
        } else {
            $fileName = Util::toSnakeCase($className);
        }
        $fileName = $timestamp . $fileName . '.php';

        $filePath = $path . DIRECTORY_SEPARATOR . $fileName;

        if (is_file($filePath)) {
            throw new InvalidArgumentException(sprintf(
                'The file "%s" already exists',
                $filePath,
            ));
        }

        // Get the alternative template and static class options from the config, but only allow one of them.
        $defaultAltTemplate = $this->getConfig()->getTemplateFile();
        $defaultCreationClassName = $this->getConfig()->getTemplateClass();
        $defaultStyle = $this->getConfig()->getTemplateStyle();
        if ($defaultAltTemplate && $defaultCreationClassName) {
            throw new InvalidArgumentException('Cannot define template:class and template:file at the same time');
        }

        // Get the alternative template and static class options from the command line, but only allow one of them.
        /** @var string|null $altTemplate */
        $altTemplate = $input->getOption('template');
        /** @var string|null $creationClassName */
        $creationClassName = $input->getOption('class');
        $style = $input->getOption('style');

        if ($altTemplate && $creationClassName) {
            throw new InvalidArgumentException('Cannot use --template and --class at the same time');
        }

        if ($style && !in_array($style, [Config::TEMPLATE_STYLE_CHANGE, Config::TEMPLATE_STYLE_UP_DOWN])) {
            throw new InvalidArgumentException('--style should be one of ' . Config::TEMPLATE_STYLE_CHANGE . ' or ' . Config::TEMPLATE_STYLE_UP_DOWN);
        }

        // If no commandline options then use the defaults.
        if (!$altTemplate && !$creationClassName) {
            $altTemplate = $defaultAltTemplate;
            $creationClassName = $defaultCreationClassName;
        }

        // Verify the alternative template file's existence.
        if ($altTemplate && !is_file($altTemplate)) {
            throw new InvalidArgumentException(sprintf(
                'The alternative template file "%s" does not exist',
                $altTemplate,
            ));
        }

        // Verify that the template creation class (or the aliased class) exists and that it implements the required interface.
        $aliasedClassName = null;
        if ($creationClassName) {
            // Supplied class does not exist, is it aliased?
            if (!class_exists($creationClassName)) {
                $aliasedClassName = $this->getConfig()->getAlias($creationClassName);
                if ($aliasedClassName && !class_exists($aliasedClassName)) {
                    throw new InvalidArgumentException(sprintf(
                        'The class "%s" via the alias "%s" does not exist',
                        $aliasedClassName,
                        $creationClassName,
                    ));
                } elseif (!$aliasedClassName) {
                    throw new InvalidArgumentException(sprintf(
                        'The class "%s" does not exist',
                        $creationClassName,
                    ));
                }
            }

            // Does the class implement the required interface?
            if (!$aliasedClassName && !is_subclass_of($creationClassName, self::CREATION_INTERFACE)) {
                throw new InvalidArgumentException(sprintf(
                    'The class "%s" does not implement the required interface "%s"',
                    $creationClassName,
                    self::CREATION_INTERFACE,
                ));
            } elseif ($aliasedClassName && !is_subclass_of($aliasedClassName, self::CREATION_INTERFACE)) {
                throw new InvalidArgumentException(sprintf(
                    'The class "%s" via the alias "%s" does not implement the required interface "%s"',
                    $aliasedClassName,
                    $creationClassName,
                    self::CREATION_INTERFACE,
                ));
            }
        }

        // Use the aliased class.
        $creationClassName = $aliasedClassName ?: $creationClassName;

        // Determine the appropriate mechanism to get the template
        if ($creationClassName) {
            // Get the template from the creation class
            $creationClass = new $creationClassName($input, $output);
            $contents = $creationClass->getMigrationTemplate();
        } else {
            // Load the alternative template if it is defined.
            $contents = file_get_contents($altTemplate ?: $this->getMigrationTemplateFilename($style ?: $defaultStyle));
        }

        // inject the class names appropriate to this migration
        $classes = [
            '$namespaceDefinition' => $namespace !== null ? (PHP_EOL . 'namespace ' . $namespace . ';' . PHP_EOL) : '',
            '$namespace' => $namespace,
            '$useClassName' => $this->getConfig()->getMigrationBaseClassName(false),
            '$className' => $className,
            '$version' => Util::getVersionFromFileName($fileName),
            '$baseClassName' => $this->getConfig()->getMigrationBaseClassName(true),
        ];
        $contents = strtr($contents, $classes);

        $handle = fopen($filePath, 'x');
        if ($handle === false) {
            throw new RuntimeException(sprintf('The file "%s" could not be created', $filePath));
        }
        try {
            if (fwrite($handle, $contents) !== strlen($contents)) {
                throw new RuntimeException(sprintf('The file "%s" could not be written to', $filePath));
            }
        } finally {
            fclose($handle);
        }

        // Do we need to do the post creation call to the creation class?
        if (isset($creationClass)) {
            /** @var \Phinx\Migration\CreationInterface $creationClass */
            $creationClass->postMigrationCreation($filePath, $className, $this->getConfig()->getMigrationBaseClassName());
        }

        $output->writeln('<info>using migration base class</info> ' . $classes['$useClassName'], $this->verbosityLevel);

        if (!empty($altTemplate)) {
            $output->writeln('<info>using alternative template</info> ' . $altTemplate, $this->verbosityLevel);
        } elseif (!empty($creationClassName)) {
            $output->writeln('<info>using template creation class</info> ' . $creationClassName, $this->verbosityLevel);
        } else {
            $output->writeln('<info>using default template</info>', $this->verbosityLevel);
        }

        $output->writeln('<info>created</info> ' . Util::relativePath($filePath), $this->verbosityLevel);

        return self::CODE_SUCCESS;
    }

    /**
     * @param list<string> $paths
     * @return array<int, true>
     */
    private static function collectExistingVersions(array $paths): array
    {
        $versions = [];
        foreach (Util::getFiles($paths) as $file) {
            if (Util::isValidMigrationFileName(basename($file))) {
                $versions[Util::getVersionFromFileName(basename($file))] = true;
            }
        }

        return $versions;
    }

    /**
     * @param list<string> $paths
     */
    private function isGloballyUniqueClassName(string $className, array $paths): bool
    {
        foreach (Util::getFiles($paths) as $file) {
            if (Util::isValidMigrationFileName(basename($file))
                && strcasecmp(Util::mapFileNameToClassName(basename($file)), $className) === 0) {
                return false;
            }
        }

        return true;
    }

    private static function validateClassName(string $className): void
    {
        if (!Util::isValidPhinxClassName($className)) {
            throw new InvalidArgumentException(sprintf('The migration class name "%s" is invalid. Please use CamelCase format.', $className));
        }
        // TOKEN_PARSE catches syntax keywords; these names are rejected later by the PHP compiler.
        if (in_array(strtolower($className), ['parent', 'self', 'true', 'false', 'null', 'int', 'float', 'string', 'bool', 'mixed', 'never', 'void', 'object', 'iterable'], true)) {
            throw new InvalidArgumentException(sprintf('The migration class name "%s" is a reserved PHP keyword.', $className));
        }
        try {
            foreach (token_get_all('<?php class ' . $className . ' {}', TOKEN_PARSE) as $token) {
                if (is_array($token) && $token[0] === T_STRING && $token[1] === $className) {
                    return;
                }
            }
        } catch (ParseError $error) {
            throw new InvalidArgumentException(sprintf('The migration class name "%s" is a reserved PHP keyword.', $className), 0, $error);
        }
        throw new InvalidArgumentException(sprintf('The migration class name "%s" is invalid.', $className));
    }

    /**
     * @param array<int, true> $occupied
     */
    private static function nextUniqueVersion(string $currentVersion, array $occupied): string
    {
        $candidate = DateTimeImmutable::createFromFormat('!YmdHis', $currentVersion, new DateTimeZone('UTC'));
        if ($candidate === false || $candidate->format('YmdHis') !== $currentVersion) {
            throw new InvalidArgumentException(sprintf('Invalid migration timestamp "%s".', $currentVersion));
        }
        do {
            $candidate = $candidate->modify('+1 second');
            $formatted = $candidate->format('YmdHis');
        } while (isset($occupied[(int) $formatted]));

        return $formatted;
    }
}
