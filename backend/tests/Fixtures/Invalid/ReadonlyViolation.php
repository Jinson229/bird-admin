<?php

declare(strict_types=1);

namespace Tests\Fixtures\Invalid;

final readonly class ReadonlyClassFixture
{
    public function __construct(public string $name) {}
}

final class ReadonlyPropertyFixture
{
    public readonly int $id;

    public function __construct(public readonly string $code)
    {
        $this->id = 1;
    }
}
