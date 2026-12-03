<?php

declare(strict_types=1);

namespace app\common\event;

use RuntimeException;

final class EventRecursionException extends RuntimeException {}
