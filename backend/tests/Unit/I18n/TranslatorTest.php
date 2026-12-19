<?php

declare(strict_types=1);

use app\common\i18n\RequestLocale;
use app\common\i18n\Translator;
use app\common\module\ModuleConfigException;
use app\common\module\ModuleRegistry;
use Webman\Context;

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('Translator translates common keys with explicit locale, context locale, and placeholder interpolation without mutating singleton locale', function (): void {
    $initialSingletonLocale = Translator::instance()->getLocale();

    expect(Translator::trans('http.not_found', [], Translator::DOMAIN_COMMON, RequestLocale::LOCALE_ZH_CN))
        ->toBe('请求的资源不存在')
        ->and(Translator::trans('http.not_found', [], Translator::DOMAIN_COMMON, RequestLocale::LOCALE_EN))
        ->toBe('Resource not found')
        ->and(Translator::trans('auth.missing_permission', ['permission' => 'system:user:list'], Translator::DOMAIN_COMMON, RequestLocale::LOCALE_ZH_CN))
        ->toBe('缺少所需权限：system:user:list')
        ->and(Translator::trans('auth.missing_permission', ['permission' => 'system:user:list'], Translator::DOMAIN_COMMON, RequestLocale::LOCALE_EN))
        ->toBe('Missing required permission: system:user:list');

    // Reads RequestLocale::current() when $locale is omitted
    RequestLocale::bind(RequestLocale::LOCALE_EN);
    expect(Translator::trans('http.internal_error'))->toBe('Internal server error');

    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    expect(Translator::trans('http.internal_error'))->toBe('服务器内部错误，请稍后再试');

    // Singleton default locale is never mutated
    expect(Translator::instance()->getLocale())->toBe($initialSingletonLocale);
});

test('Translator falls back safely on missing keys and loads module lang directories via ModuleRegistry', function (): void {
    $tmpBase = sys_get_temp_dir() . '/bird-i18n-test-' . bin2hex(random_bytes(4));
    mkdir($tmpBase . '/zh_CN', 0755, true);
    mkdir($tmpBase . '/en', 0755, true);

    file_put_contents($tmpBase . '/zh_CN/messages.php', "<?php\ndeclare(strict_types=1);\nreturn ['hello' => '你好，:name', 'only_zh' => '仅中文兜底'];\n");
    file_put_contents($tmpBase . '/en/messages.php', "<?php\ndeclare(strict_types=1);\nreturn ['hello' => 'Hello, :name'];\n");
    file_put_contents($tmpBase . '/en/menus.php', "<?php\ndeclare(strict_types=1);\nreturn ['demo.items' => 'Demo Items'];\n");

    $registry = new ModuleRegistry();
    $registry->loadRawManifests([
        [
            'source' => 'memory://demo/module.php',
            'manifest' => [
                'name' => 'demo',
                'layer' => 'business',
                'requires' => [],
                'lang' => $tmpBase,
                'permissions' => [],
                'listeners' => [],
            ],
        ],
    ]);

    expect($registry->langDirectories())->toBe(['demo' => $tmpBase]);

    Translator::registerFromRegistry($registry);

    expect(Translator::trans('hello', ['name' => 'Bird'], Translator::moduleDomain('demo'), RequestLocale::LOCALE_ZH_CN))
        ->toBe('你好，Bird')
        ->and(Translator::trans('hello', ['name' => 'Bird'], Translator::moduleDomain('demo'), RequestLocale::LOCALE_EN))
        ->toBe('Hello, Bird')
        ->and(Translator::trans('only_zh', [], Translator::moduleDomain('demo'), RequestLocale::LOCALE_EN))
        ->toBe('仅中文兜底')
        ->and(Translator::trans('demo.items', [], Translator::moduleDomain('demo', 'menus'), RequestLocale::LOCALE_EN))
        ->toBe('Demo Items')
        ->and(Translator::trans('nonexistent.key', [], Translator::moduleDomain('demo'), RequestLocale::LOCALE_EN))
        ->toBe('nonexistent.key')
        ->and(Translator::has('demo.items', Translator::moduleDomain('demo', 'menus'), RequestLocale::LOCALE_EN))
        ->toBeTrue()
        ->and(Translator::has('nonexistent.key', Translator::moduleDomain('demo'), RequestLocale::LOCALE_EN))
        ->toBeFalse();
});

test('ModuleRegistry fails fast when module manifest declares invalid or missing lang directory', function (): void {
    $registry = new ModuleRegistry();

    expect(static function () use ($registry): void {
        $registry->loadRawManifests([
            [
                'source' => 'memory://broken/module.php',
                'manifest' => [
                    'name' => 'broken',
                    'layer' => 'business',
                    'requires' => [],
                    'lang' => '/non-existent-lang-dir-' . bin2hex(random_bytes(4)),
                    'permissions' => [],
                    'listeners' => [],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'Invalid or missing lang directory');

    expect(static function () use ($registry): void {
        $registry->loadRawManifests([
            [
                'source' => 'memory://broken2/module.php',
                'manifest' => [
                    'name' => 'broken2',
                    'layer' => 'business',
                    'requires' => [],
                    'lang' => 123,
                    'permissions' => [],
                    'listeners' => [],
                ],
            ],
        ]);
    })->toThrow(ModuleConfigException::class, 'Invalid or missing lang directory');
});
