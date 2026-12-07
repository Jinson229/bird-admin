<?php

declare(strict_types=1);

namespace app\common\event;

use InvalidArgumentException;
use LogicException;
use ReflectionMethod;
use support\Container;
use Webman\Context;

/**
 * 轻量同步事件总线。
 * 监听器于 Worker 启动期一次性装配并冻结，运行时按声明顺序同步执行并复用调用方数据库事务。
 */
final class EventBus
{
    public const int DEFAULT_MAX_DEPTH = 8;

    private const string DEPTH_CONTEXT_KEY = 'bird.event.dispatch_depth';

    /** @var array<class-string, list<array{0: class-string, 1: string}>> */
    private array $listeners = [];

    private bool $frozen = false;

    private int $maxDepth;

    /** @var (callable(class-string): object)|null */
    private $resolver;

    /**
     * @param (callable(class-string): object)|null $resolver
     */
    public function __construct(int $maxDepth = self::DEFAULT_MAX_DEPTH, ?callable $resolver = null)
    {
        if ($maxDepth < 1) {
            throw new InvalidArgumentException('EventBus maxDepth must be at least 1.');
        }

        $this->maxDepth = $maxDepth;
        $this->resolver = $resolver;
    }

    public function isFrozen(): bool
    {
        return $this->frozen;
    }

    public static function instance(): self
    {
        $resolved = Container::get(self::class);
        if ($resolved instanceof self) {
            return $resolved;
        }

        return new self();
    }

    /**
     * 启动期校验并冻结事件监听映射；冻结后禁止运行期动态变更以保证常驻内存一致性。
     *
     * @param array<class-string, list<array{0: class-string, 1: string}>> $listenersByEvent
     */
    public function boot(array $listenersByEvent): void
    {
        if ($this->frozen) {
            throw new LogicException('EventBus is frozen after boot and cannot be mutated at runtime.');
        }

        $validated = [];
        foreach ($listenersByEvent as $eventClass => $entries) {
            foreach ($entries as $entry) {
                self::assertValidListener($entry[0], $entry[1]);
                $validated[$eventClass][] = [$entry[0], $entry[1]];
            }
        }

        $this->listeners = $validated;
        $this->frozen = true;
    }

    /**
     * @param class-string $eventClass
     * @return list<array{0: class-string, 1: string}>
     */
    public function listenersFor(string $eventClass): array
    {
        return $this->listeners[$eventClass] ?? [];
    }

    /**
     * 同步派发事件：按顺序调用无状态监听器，异常直接向上传播触发主事务回滚，并通过请求级深度计数防止无限递归。
     */
    public function dispatch(object $event): void
    {
        $eventClass = $event::class;
        $entries = $this->listeners[$eventClass] ?? [];
        if ($entries === []) {
            return;
        }

        $currentDepth = Context::get(self::DEPTH_CONTEXT_KEY, 0);
        $depth = is_int($currentDepth) ? $currentDepth : 0;
        if ($depth >= $this->maxDepth) {
            throw new EventRecursionException(sprintf(
                'Event recursion depth exceeded maximum (%d) while dispatching %s.',
                $this->maxDepth,
                $eventClass
            ));
        }

        Context::set(self::DEPTH_CONTEXT_KEY, $depth + 1);

        try {
            foreach ($entries as [$listenerClass, $method]) {
                $listener = $this->resolveListener($listenerClass);
                $callable = [$listener, $method];
                if (!is_callable($callable)) {
                    throw new LogicException(sprintf('Listener %s::%s is not callable.', $listenerClass, $method));
                }
                $callable($event);
            }
        } finally {
            Context::set(self::DEPTH_CONTEXT_KEY, $depth);
        }
    }

    /**
     * @param class-string $class
     */
    public static function assertValidListener(string $class, string $method): void
    {
        if (!class_exists($class)) {
            throw new InvalidArgumentException(sprintf('Event listener class %s does not exist.', $class));
        }

        if (!method_exists($class, $method)) {
            throw new InvalidArgumentException(sprintf('Event listener method %s::%s does not exist.', $class, $method));
        }

        $reflection = new ReflectionMethod($class, $method);
        if (!$reflection->isPublic() || $reflection->isStatic() || $reflection->isAbstract()) {
            throw new InvalidArgumentException(sprintf(
                'Event listener method %s::%s must be a public non-static concrete method.',
                $class,
                $method
            ));
        }
    }

    /**
     * @param class-string $listenerClass
     */
    private function resolveListener(string $listenerClass): object
    {
        if ($this->resolver !== null) {
            return ($this->resolver)($listenerClass);
        }

        $resolved = Container::get($listenerClass);
        if (!is_object($resolved)) {
            throw new LogicException(sprintf('Container did not resolve object for listener %s.', $listenerClass));
        }

        return $resolved;
    }
}
