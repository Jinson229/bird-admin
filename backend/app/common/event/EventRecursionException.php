<?php

declare(strict_types=1);

namespace app\common\event;

use RuntimeException;

/**
 * 同步事件递归派发深度超出上限时抛出的保护性异常。
 */
final class EventRecursionException extends RuntimeException {}
