<?php

declare(strict_types=1);

$container = new Webman\Container();
$dependencePath = __DIR__ . '/dependence.php';
if (is_file($dependencePath)) {
    /** @var array<string, callable> $definitions */
    $definitions = require $dependencePath;
    $container->addDefinitions($definitions);
}

return $container;
