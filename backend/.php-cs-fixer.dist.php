<?php

declare(strict_types=1);

use PhpCsFixer\Config;
use PhpCsFixer\Finder;

$finder = Finder::create()
    ->in([
        __DIR__ . '/app/common',
        __DIR__ . '/tests',
        __DIR__ . '/phpstan/rules',
        __DIR__ . '/database/migrations',
    ])
    ->name('*.php')
    ->notPath('Fixtures/Invalid');

if (is_dir(__DIR__ . '/app/module')) {
    $finder->in(__DIR__ . '/app/module');
}

return (new Config())
    ->setCacheFile(__DIR__ . '/runtime/.php-cs-fixer.cache')
    ->setRiskyAllowed(true)
    ->setRules([
        '@PER-CS2.0' => true,
        'declare_strict_types' => true,
        'no_unused_imports' => true,
        'ordered_imports' => ['sort_algorithm' => 'alpha'],
        'single_quote' => true,
        'trailing_comma_in_multiline' => true,
    ])
    ->setFinder($finder);
