<?php

declare(strict_types=1);

namespace app\common\database;

use app\common\exception\ValidationException;
use app\common\validation\PaginationValidator;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use InvalidArgumentException;
use LogicException;
use support\Db;
use Webman\Context;

abstract class BaseTable
{
    public const string CONNECTION = 'mysql';

    public const string TABLE = '';

    public const string PK = 'id';

    /** @var list<string> */
    public const array DEFAULT_COLUMNS = [];

    /** @var list<string> */
    public const array WRITABLE_COLUMNS = [];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [];

    public const string CONNECTION_OVERRIDE_PREFIX = 'bird.db.connection_override.';

    public static function col(string $column, ?string $alias = null): string
    {
        return ($alias ?? static::tableName()) . '.' . $column;
    }

    /**
     * @param list<string>|null $columns
     */
    public static function query(?array $columns = null): Builder
    {
        $selected = self::resolveSelectColumns($columns);

        return self::rawTableQuery()->select($selected);
    }

    /**
     * @param list<string>|null $columns
     */
    public static function queryAs(string $alias, ?array $columns = null): Builder
    {
        $trimmedAlias = trim($alias);
        if ($trimmedAlias === '') {
            throw new InvalidArgumentException('Table alias must be a non-empty string.');
        }

        $selected = self::resolveSelectColumns($columns);
        $qualified = [];
        foreach ($selected as $column) {
            $qualified[] = str_contains($column, '.') ? $column : $trimmedAlias . '.' . $column;
        }

        return self::connection()
            ->table(static::tableName() . ' as ' . $trimmedAlias)
            ->select($qualified);
    }

    /**
     * @param list<string>|null $columns
     * @return array<string, mixed>|null
     */
    public static function find(int|string $id, ?array $columns = null): ?array
    {
        $row = self::query($columns)
            ->where(static::PK, $id)
            ->first();

        return self::rowToArray($row);
    }

    public static function existsById(int|string $id): bool
    {
        return self::rawTableQuery()
            ->where(static::PK, $id)
            ->exists();
    }

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    public static function filterWritable(array $data): array
    {
        $allowed = array_flip(static::WRITABLE_COLUMNS);
        $filtered = [];

        foreach ($data as $column => $value) {
            if (isset($allowed[$column])) {
                $filtered[$column] = $value;
            }
        }

        if ($filtered === []) {
            throw new ValidationException('No writable fields provided.', [
                '_data' => ['No writable fields provided.'],
            ]);
        }

        return $filtered;
    }

    /**
     * @param array<string, mixed> $data
     */
    public static function insert(array $data): bool
    {
        $filtered = static::filterWritable($data);

        return self::rawTableQuery()->insert($filtered);
    }

    /**
     * @param array<string, mixed> $data
     */
    public static function insertGetId(array $data): int
    {
        $filtered = static::filterWritable($data);

        return (int) self::rawTableQuery()->insertGetId($filtered, static::PK);
    }

    /**
     * @param array<string, mixed> $data
     */
    public static function updateById(int|string $id, array $data): int
    {
        $filtered = static::filterWritable($data);

        return self::rawTableQuery()
            ->where(static::PK, $id)
            ->update($filtered);
    }

    /**
     * @param array<string, mixed> $conditions
     * @param array<string, mixed> $data
     */
    public static function updateWhere(array $conditions, array $data): int
    {
        if ($conditions === []) {
            throw new InvalidArgumentException('updateWhere() requires at least one condition.');
        }

        $filtered = static::filterWritable($data);
        $query = self::rawTableQuery();
        self::applyEqualityConditions($query, $conditions);

        return $query->update($filtered);
    }

    public static function deleteById(int|string $id): int
    {
        return self::rawTableQuery()
            ->where(static::PK, $id)
            ->delete();
    }

    /**
     * @param array<string, mixed> $conditions
     */
    public static function deleteWhere(array $conditions): int
    {
        if ($conditions === []) {
            throw new InvalidArgumentException('deleteWhere() requires at least one condition.');
        }

        $query = self::rawTableQuery();
        self::applyEqualityConditions($query, $conditions);

        return $query->delete();
    }

    public static function applySort(
        Builder $query,
        ?string $sortBy = null,
        string $direction = 'desc',
        ?string $tableAlias = null,
    ): Builder {
        $normalizedDirection = strtolower(trim($direction));
        if ($normalizedDirection !== 'asc' && $normalizedDirection !== 'desc') {
            throw new ValidationException('Invalid sort direction.', [
                'sort_dir' => ['The sort_dir field must be asc or desc.'],
            ]);
        }

        $primaryColumn = static::PK;
        if ($sortBy !== null && trim($sortBy) !== '') {
            $candidate = trim($sortBy);
            if (!in_array($candidate, static::SORTABLE_COLUMNS, true)) {
                throw new ValidationException('Invalid sort field.', [
                    'sort_by' => ['The selected sort_by field is not sortable.'],
                ]);
            }
            $primaryColumn = $candidate;
        }

        $prefix = $tableAlias !== null && $tableAlias !== '' ? $tableAlias . '.' : '';
        $query->orderBy($prefix . $primaryColumn, $normalizedDirection);

        if ($primaryColumn !== static::PK) {
            $query->orderBy($prefix . static::PK, $normalizedDirection);
        }

        return $query;
    }

    /**
     * @param list<string>|null $columns
     * @return array{items: list<array<string, mixed>>, total: int, page: int, page_size: int}
     */
    public static function paginate(
        Builder $query,
        mixed $page = PaginationValidator::DEFAULT_PAGE,
        mixed $pageSize = PaginationValidator::DEFAULT_PAGE_SIZE,
        ?array $columns = null,
    ): array {
        $pagination = PaginationValidator::resolve([
            'page' => $page,
            'page_size' => $pageSize,
        ]);

        $selectedColumns = self::resolveSelectColumns($columns);
        $orderedQuery = clone $query;
        self::ensureStableOrder($orderedQuery);

        $countQuery = $orderedQuery->cloneWithout(['columns', 'orders', 'limit', 'offset'])
            ->cloneWithoutBindings(['select', 'order']);
        $total = (int) $countQuery->count();

        if ($total === 0) {
            return [
                'items' => [],
                'total' => 0,
                'page' => $pagination['page'],
                'page_size' => $pagination['page_size'],
            ];
        }

        $rows = $orderedQuery
            ->forPage($pagination['page'], $pagination['page_size'])
            ->get($selectedColumns);

        $items = [];
        foreach ($rows as $row) {
            $converted = self::rowToArray($row);
            if ($converted !== null) {
                $items[] = $converted;
            }
        }

        return [
            'items' => $items,
            'total' => $total,
            'page' => $pagination['page'],
            'page_size' => $pagination['page_size'],
        ];
    }

    public static function tableName(): string
    {
        if (static::TABLE === '') {
            throw new LogicException(static::class . ' must define a non-empty TABLE constant.');
        }

        return static::TABLE;
    }

    public static function connection(): Connection
    {
        $override = Context::get(self::CONNECTION_OVERRIDE_PREFIX . static::CONNECTION);
        if ($override instanceof Connection) {
            return $override;
        }

        /** @var Connection $connection */
        $connection = Db::connection(static::CONNECTION);

        return $connection;
    }

    /**
     * @return array<string, mixed>|null
     */
    protected static function rowToArray(mixed $row): ?array
    {
        if ($row === null) {
            return null;
        }

        if (is_array($row)) {
            $normalized = [];
            foreach ($row as $key => $value) {
                $normalized[(string) $key] = $value;
            }

            return $normalized;
        }

        if (is_object($row)) {
            $vars = get_object_vars($row);
            $normalized = [];
            foreach ($vars as $key => $value) {
                $normalized[(string) $key] = $value;
            }

            return $normalized;
        }

        return null;
    }

    private static function rawTableQuery(): Builder
    {
        return self::connection()->table(static::tableName());
    }

    /**
     * @param list<string>|null $columns
     * @return list<string>
     */
    private static function resolveSelectColumns(?array $columns): array
    {
        $selected = $columns ?? static::DEFAULT_COLUMNS;
        if ($selected === []) {
            throw new LogicException(static::class . ' must specify explicit select columns (SELECT * is forbidden).');
        }

        foreach ($selected as $column) {
            $trimmed = trim($column);
            if ($trimmed === '*' || str_ends_with($trimmed, '.*')) {
                throw new InvalidArgumentException('SELECT * is forbidden; specify explicit columns.');
            }
        }

        return $selected;
    }

    /**
     * @param array<string, mixed> $conditions
     */
    private static function applyEqualityConditions(Builder $query, array $conditions): void
    {
        foreach ($conditions as $column => $value) {
            if ($value === null) {
                $query->whereNull($column);
            } else {
                $query->where($column, $value);
            }
        }
    }

    private static function ensureStableOrder(Builder $query): void
    {
        $orders = $query->orders;
        if (!is_array($orders) || $orders === []) {
            self::applySort($query, null, 'desc');

            return;
        }

        foreach ($orders as $order) {
            if (!is_array($order) || !isset($order['column']) || !is_string($order['column'])) {
                continue;
            }
            $col = $order['column'];
            if ($col === static::PK || str_ends_with($col, '.' . static::PK)) {
                return;
            }
        }

        $query->orderBy(static::PK, 'desc');
    }
}
