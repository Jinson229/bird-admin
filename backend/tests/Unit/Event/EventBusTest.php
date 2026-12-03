<?php

declare(strict_types=1);

use app\common\database\BaseTable;
use app\common\database\TransactionManager;
use app\common\event\EventBus;
use app\common\event\EventRecursionException;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Grammars\MySqlGrammar;
use Illuminate\Database\Query\Processors\MySqlProcessor;
use Webman\Context;

final class SampleUserDeletingEvent
{
    public int $userId;

    /** @var list<string> */
    public array $trace = [];

    public function __construct(int $userId)
    {
        $this->userId = $userId;
    }
}

final class FirstListener
{
    public function handle(SampleUserDeletingEvent $event): void
    {
        $event->trace[] = 'first:' . $event->userId;
    }
}

final class SecondListener
{
    public function handle(SampleUserDeletingEvent $event): void
    {
        $event->trace[] = 'second:' . $event->userId;
    }
}

final class FailingListener
{
    public function handle(SampleUserDeletingEvent $event): void
    {
        $event->trace[] = 'failing';

        throw new RuntimeException('User has active orders');
    }
}

final class RecursiveListener
{
    private EventBus $bus;

    public function __construct(EventBus $bus)
    {
        $this->bus = $bus;
    }

    public function handle(SampleUserDeletingEvent $event): void
    {
        $this->bus->dispatch($event);
    }
}

final class EventTestPdo extends PDO
{
    public bool $active = false;

    public bool $rolledBack = false;

    public function __construct() {}

    public function beginTransaction(): bool
    {
        $this->active = true;

        return true;
    }

    public function commit(): bool
    {
        $this->active = false;

        return true;
    }

    public function rollBack(): bool
    {
        $this->active = false;
        $this->rolledBack = true;

        return true;
    }

    public function inTransaction(): bool
    {
        return $this->active;
    }
}

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('EventBus freezes listeners at boot and dispatches deterministically in order', function (): void {
    $bus = new EventBus(8, static fn(string $class): object => new $class());
    $bus->boot([
        SampleUserDeletingEvent::class => [
            [FirstListener::class, 'handle'],
            [SecondListener::class, 'handle'],
        ],
    ]);

    $event = new SampleUserDeletingEvent(42);
    $bus->dispatch($event);

    expect($event->trace)->toBe(['first:42', 'second:42'])
        ->and(static fn() => $bus->boot([]))->toThrow(LogicException::class);
});

test('EventBus propagates listener exception to roll back outer TransactionManager transaction', function (): void {
    $pdo = new EventTestPdo();
    $conn = new Connection($pdo, 'test_db', '', ['name' => 'mysql']);
    $conn->setQueryGrammar(new MySqlGrammar($conn));
    $conn->setPostProcessor(new MySqlProcessor());
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $bus = new EventBus(8, static fn(string $class): object => new $class());
    $bus->boot([
        SampleUserDeletingEvent::class => [
            [FirstListener::class, 'handle'],
            [FailingListener::class, 'handle'],
            [SecondListener::class, 'handle'],
        ],
    ]);

    $afterCommitRan = false;
    $event = new SampleUserDeletingEvent(7);

    expect(static function () use ($bus, $event, &$afterCommitRan): void {
        TransactionManager::run(static function () use ($bus, $event, &$afterCommitRan): void {
            TransactionManager::afterCommit(static function () use (&$afterCommitRan): void {
                $afterCommitRan = true;
            }, 'notify');

            $bus->dispatch($event);
        });
    })->toThrow(RuntimeException::class, 'User has active orders');

    expect($pdo->rolledBack)->toBeTrue()
        ->and($afterCommitRan)->toBeFalse()
        ->and($event->trace)->toBe(['first:7', 'failing']);
});

test('EventBus guards against recursive event dispatch exceeding max depth', function (): void {
    $bus = null;
    $bus = new EventBus(3, static function (string $class) use (&$bus): object {
        if ($class === RecursiveListener::class) {
            /** @var EventBus $bus */
            return new RecursiveListener($bus);
        }

        return new $class();
    });
    $bus->boot([
        SampleUserDeletingEvent::class => [
            [RecursiveListener::class, 'handle'],
        ],
    ]);

    expect(static fn() => $bus->dispatch(new SampleUserDeletingEvent(1)))
        ->toThrow(EventRecursionException::class);
});
