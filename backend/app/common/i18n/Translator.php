<?php

declare(strict_types=1);

namespace app\common\i18n;

use app\common\module\ModuleRegistry;
use support\Translation;
use Symfony\Component\Translation\Loader\PhpFileLoader;
use Symfony\Component\Translation\Translator as SymfonyTranslator;
use Webman\Config;

/**
 * 后端显式多语言翻译入口：
 * 复用 Webman 原生 support\Translation::instance()（Symfony Translation），
 * 在启动期一次性只读注册共享基座与各模块语言包，每次翻译显式传入目标 locale，
 * 严禁在常驻内存单例上调用 setLocale() 避免跨请求语言污染。
 */
final class Translator
{
    public const string DOMAIN_COMMON = 'common';

    public const string DOMAIN_VALIDATION = 'validation';

    /** @var array<string, string> 已注册的模块语言目录（moduleName|langDir => realDir），仅作启动期幂等去重与校验语言包共享 */
    private static array $registeredModuleDirs = [];

    private static bool $phpLoaderEnsured = false;

    /**
     * 计算模块语言文件对应的隔离 domain：
     * messages.php -> "<module>"；其他文件（如 menus.php / validation.php）-> "<module>_<file>"。
     */
    public static function moduleDomain(string $moduleName, string $fileDomain = 'messages'): string
    {
        if ($fileDomain === '' || $fileDomain === 'messages') {
            return $moduleName;
        }

        return $moduleName . '_' . $fileDomain;
    }

    /**
     * 返回底层只读 Symfony Translator 单例，确保已加载共享基座语言包与 PhpFileLoader。
     */
    public static function instance(): SymfonyTranslator
    {
        $configured = Config::get('translation', []);
        if (!is_array($configured)) {
            $configured = [];
        }

        $defaultTranslationsPath = dirname(__DIR__, 3) . '/resource/translations';
        $config = [
            'locale' => is_string($configured['locale'] ?? null) && $configured['locale'] !== ''
                ? $configured['locale']
                : RequestLocale::LOCALE_ZH_CN,
            'fallback_locale' => is_array($configured['fallback_locale'] ?? null) && $configured['fallback_locale'] !== []
                ? $configured['fallback_locale']
                : RequestLocale::SUPPORTED_LOCALES,
            'path' => $configured['path'] ?? $defaultTranslationsPath,
        ];

        $translator = Translation::instance('', $config);
        if (!self::$phpLoaderEnsured) {
            $translator->addLoader('phpfile', new PhpFileLoader());
            self::$phpLoaderEnsured = true;
        }

        return $translator;
    }

    /**
     * 将单个业务模块的 lang/{zh_CN,en}/*.php 语言文件一次性只读注册到翻译器。
     */
    public static function registerModuleDirectory(string $moduleName, string $langDir): void
    {
        $realDir = realpath($langDir);
        if ($realDir === false || !is_dir($realDir)) {
            return;
        }

        $cacheKey = $moduleName . '|' . $realDir;
        if (isset(self::$registeredModuleDirs[$cacheKey])) {
            return;
        }

        $translator = self::instance();

        foreach (RequestLocale::SUPPORTED_LOCALES as $locale) {
            $localeDir = $realDir . DIRECTORY_SEPARATOR . $locale;
            if (!is_dir($localeDir)) {
                continue;
            }

            $entries = scandir($localeDir);
            if (!is_array($entries)) {
                continue;
            }
            sort($entries);

            foreach ($entries as $entry) {
                if ($entry === '.' || $entry === '..' || !str_ends_with($entry, '.php')) {
                    continue;
                }
                $filePath = $localeDir . DIRECTORY_SEPARATOR . $entry;
                if (!is_file($filePath)) {
                    continue;
                }
                $fileDomain = basename($entry, '.php');
                if ($fileDomain === '') {
                    continue;
                }
                $domain = self::moduleDomain($moduleName, $fileDomain);
                $translator->addResource('phpfile', $filePath, $locale, $domain);
            }
        }

        self::$registeredModuleDirs[$cacheKey] = $realDir;
    }

    /**
     * 返回全部已注册的模块语言目录路径（供校验器工厂合并模块字段 attributes）。
     *
     * @return list<string>
     */
    public static function registeredModuleDirectories(): array
    {
        return array_values(array_unique(array_values(self::$registeredModuleDirs)));
    }

    /**
     * 从 ModuleRegistry 聚合注册全部已声明模块的 lang 目录（幂等）。
     */
    public static function registerFromRegistry(ModuleRegistry $registry): void
    {
        foreach ($registry->langDirectories() as $moduleName => $langDir) {
            self::registerModuleDirectory($moduleName, $langDir);
        }
    }

    /**
     * 按显式目标语言（缺省读取当前请求上下文语言）翻译指定 domain 与 key，支持占位替换与回退链。
     *
     * @param array<string, int|float|string> $parameters
     */
    public static function trans(
        string $key,
        array $parameters = [],
        string $domain = self::DOMAIN_COMMON,
        ?string $locale = null,
    ): string {
        self::syncDefaultRegistry();
        $targetLocale = ($locale !== null ? RequestLocale::normalize($locale) : null) ?? RequestLocale::current();

        $normalizedParams = [];
        foreach ($parameters as $paramKey => $paramValue) {
            $stringValue = (string) $paramValue;
            if (str_starts_with($paramKey, ':') || str_starts_with($paramKey, '%')) {
                $normalizedParams[$paramKey] = $stringValue;
            } else {
                $normalizedParams[':' . $paramKey] = $stringValue;
            }
        }

        return self::instance()->trans($key, $normalizedParams, $domain, $targetLocale);
    }

    /**
     * 检查目标语言（含其回退链）在指定 domain 下是否存在给定翻译键。
     */
    public static function has(
        string $key,
        string $domain = self::DOMAIN_COMMON,
        ?string $locale = null,
    ): bool {
        self::syncDefaultRegistry();
        $targetLocale = ($locale !== null ? RequestLocale::normalize($locale) : null) ?? RequestLocale::current();

        return self::instance()->getCatalogue($targetLocale)->has($key, $domain);
    }

    /**
     * 清理模块目录幂等缓存标记（仅用于单元测试隔离）。
     */
    public static function resetRegisteredModules(): void
    {
        self::$registeredModuleDirs = [];
    }

    private static function syncDefaultRegistry(): void
    {
        $registry = ModuleRegistry::instance();
        if ($registry->isBooted()) {
            self::registerFromRegistry($registry);

            return;
        }

        if (self::$registeredModuleDirs !== []) {
            return;
        }

        $modulesRoot = dirname(__DIR__, 2) . '/module';
        if (!is_dir($modulesRoot)) {
            return;
        }

        $entries = scandir($modulesRoot);
        if (!is_array($entries)) {
            return;
        }
        sort($entries);

        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $langDir = $modulesRoot . DIRECTORY_SEPARATOR . $entry . DIRECTORY_SEPARATOR . 'lang';
            if (is_dir($langDir)) {
                self::registerModuleDirectory($entry, $langDir);
            }
        }
    }
}
