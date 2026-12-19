<?php

declare(strict_types=1);

namespace app\common\validation;

use app\common\i18n\RequestLocale;
use app\common\i18n\Translator;
use app\common\module\ModuleRegistry;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Translation\FileLoader;
use Illuminate\Translation\Translator as IlluminateTranslator;
use Illuminate\Validation\Factory;

/**
 * 按受支持语言白名单（zh_CN / en）隔离维护的只读 Illuminate Validation Factory：
 * 避免 webman/validation 原生单实例静态缓存固定语言在 Workerman 常驻内存下导致跨请求串语言。
 */
final class LocalizedValidationFactory
{
    /** @var array<string, Factory> 仅缓存受支持白名单语言（最多 2 个只读实例） */
    private static array $factories = [];

    private static string $pathsFingerprint = '';

    public static function forLocale(?string $locale = null): Factory
    {
        $resolved = ($locale !== null ? RequestLocale::normalize($locale) : null) ?? RequestLocale::current();
        $paths = self::resolveTranslationPaths();
        $fingerprint = implode('|', $paths);

        if ($fingerprint !== self::$pathsFingerprint) {
            self::$factories = [];
            self::$pathsFingerprint = $fingerprint;
        }

        if (!isset(self::$factories[$resolved])) {
            self::$factories[$resolved] = self::createFactory($resolved, $paths);
        }

        return self::$factories[$resolved];
    }

    /**
     * 清理缓存工厂（仅用于单元测试隔离）。
     */
    public static function reset(): void
    {
        self::$factories = [];
        self::$pathsFingerprint = '';
    }

    /**
     * @param list<string> $paths
     */
    private static function createFactory(string $locale, array $paths): Factory
    {
        $filesystem = new Filesystem();
        $basePath = $paths[0] ?? '';
        $loader = new FileLoader($filesystem, $basePath);
        foreach ($paths as $index => $path) {
            if ($index > 0) {
                $loader->addPath($path);
            }
        }

        $translator = new IlluminateTranslator($loader, $locale);
        $fallback = $locale === RequestLocale::LOCALE_ZH_CN
            ? RequestLocale::LOCALE_EN
            : RequestLocale::LOCALE_ZH_CN;
        $translator->setFallback($fallback);

        return new Factory($translator);
    }

    /**
     * 按覆盖优先级收集校验语言包路径：
     * 1. webman/validation 内置多语言包；
     * 2. 项目共享基座 resource/translations；
     * 3. ModuleRegistry 已加载模块的 lang 目录（用于合并模块字段 attributes）。
     *
     * @return list<string>
     */
    private static function resolveTranslationPaths(): array
    {
        $backendRoot = dirname(__DIR__, 3);
        $candidates = [
            $backendRoot . '/vendor/webman/validation/resources/lang',
            $backendRoot . '/resource/translations',
        ];

        $registry = ModuleRegistry::instance();
        if ($registry->isBooted()) {
            foreach ($registry->langDirectories() as $langDir) {
                $candidates[] = $langDir;
            }
        }

        foreach (Translator::registeredModuleDirectories() as $langDir) {
            $candidates[] = $langDir;
        }

        $ordered = [];
        foreach ($candidates as $path) {
            if ($path !== '' && is_dir($path) && !in_array($path, $ordered, true)) {
                $ordered[] = $path;
            }
        }

        return $ordered;
    }
}
