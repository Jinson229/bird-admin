<?php

declare(strict_types=1);

namespace app\common\module;

use RuntimeException;

/**
 * 模块清单配置非法、依赖环或路由/权限码冲突时在启动期抛出的配置异常。
 */
final class ModuleConfigException extends RuntimeException {}
