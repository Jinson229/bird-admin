<?php

declare(strict_types=1);

namespace app\common\database;

use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\common\validation\PaginationValidator;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Database\QueryException;
use InvalidArgumentException;
use LogicException;
use support\Db;
use Webman\Context;

/**
 * 静态无状态数据表基类（无 ORM，基于 Query Builder）。
 * 全项目仅允许此类调用底层 Db::table()，子类集中声明表名、列常量与可写/可排序白名单，
 * 且严禁声明 static 属性以确保 Workerman 常驻内存安全。
 */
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
     * 创建全新的表查询构建器，强制附加显式查询列以禁止 SELECT *。
     *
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
     * 按子类 WRITABLE_COLUMNS 白名单过滤写入数据；过滤后为空直接抛出 422 防止空写或越权字段落库。
     *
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
            $message = Translator::trans('data.no_writable_fields', [], Translator::DOMAIN_VALIDATION);

            throw new ValidationException($message, [
                '_data' => [$message],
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
     * 按主键列表执行受控分块批量删除（空列表直接短路返回 0），供子类分块清理过期数据复用。
     *
     * @param list<int|string> $ids
     */
    protected static function deleteByIds(array $ids): int
    {
        if ($ids === []) {
            return 0;
        }

        return self::rawTableQuery()
            ->whereIn(static::PK, $ids)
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

    /**
     * 按白名单校验排序字段与方向，并在主排序列非主键时追加主键次级排序，避免翻页数据漂移。
     */
    public static function applySort(
        Builder $query,
        ?string $sortBy = null,
        string $direction = 'desc',
        ?string $tableAlias = null,
    ): Builder {
        $normalizedDirection = strtolower(trim($direction));
        if ($normalizedDirection !== 'asc' && $normalizedDirection !== 'desc') {
            throw new ValidationException(
                Translator::trans('sort.invalid_direction', [], Translator::DOMAIN_VALIDATION),
                [
                    'sort_dir' => [Translator::trans('sort.direction_in', [], Translator::DOMAIN_VALIDATION)],
                ]
            );
        }

        $primaryColumn = static::PK;
        if ($sortBy !== null && trim($sortBy) !== '') {
            $candidate = trim($sortBy);
            if (!in_array($candidate, static::SORTABLE_COLUMNS, true)) {
                throw new ValidationException(
                    Translator::trans('sort.invalid_field', [], Translator::DOMAIN_VALIDATION),
                    [
                        'sort_by' => [Translator::trans('sort.field_not_sortable', [], Translator::DOMAIN_VALIDATION)],
                    ]
                );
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
     * 执行统一契约分页（page >= 1、page_size 1..100，越界抛 422），
     * 克隆查询后再补齐稳定排序与统计总数，避免污染调用方原始 Builder。
     *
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

    /**
     * 判断异常是否为 MySQL 唯一索引冲突（SQLSTATE 23000 / 驱动错误码 1062）。
     */
    public static function isDuplicateKeyException(QueryException $e): bool
    {
        $sqlState = (string) ($e->errorInfo[0] ?? '');
        $driverCode = (int) ($e->errorInfo[1] ?? 0);

        return $sqlState === '23000' && $driverCode === 1062;
    }

    /**
     * 解析当前请求绑定的数据库连接；优先命中测试或显式事务场景注入的请求级连接覆盖。
     */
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
     * 仅供子类受控系统方法使用：绕过表单可写白名单插入受控系统记录（如 CLI 初始化超级管理员），
     * 严禁直接接收未经映射的用户请求数组。
     *
     * @param array<string, mixed> $data
     */
    protected static function insertTrustedGetId(array $data): int
    {
        if ($data === []) {
            throw new InvalidArgumentException('insertTrustedGetId() requires non-empty data.');
        }

        return (int) self::rawTableQuery()->insertGetId($data, static::PK);
    }

    /**
     * 仅供子类受控系统方法使用：绕过表单可写白名单执行条件更新（如更新登录时间或会话版本），
     * 严禁直接接收未经映射的用户请求数组。
     *
     * @param array<string, mixed> $conditions
     * @param array<string, mixed> $data
     */
    protected static function updateTrustedWhere(array $conditions, array $data): int
    {
        if ($conditions === []) {
            throw new InvalidArgumentException('updateTrustedWhere() requires at least one condition.');
        }

        if ($data === []) {
            throw new InvalidArgumentException('updateTrustedWhere() requires non-empty data.');
        }

        $query = self::rawTableQuery();
        self::applyEqualityConditions($query, $conditions);

        return $query->update($data);
    }

    /**
     * 仅供子类受控系统方法使用：在数据库端原子自增指定整型列（如 session_version）并同步更新附带系统列。
     *
     * @param array<string, mixed> $conditions
     * @param array<string, mixed> $extraTrustedData
     */
    protected static function atomicIncrementWhere(
        array $conditions,
        string $column,
        int $amount = 1,
        array $extraTrustedData = [],
    ): int {
        if ($conditions === []) {
            throw new InvalidArgumentException('atomicIncrementWhere() requires at least one condition.');
        }

        $query = self::rawTableQuery();
        self::applyEqualityConditions($query, $conditions);

        return $query->increment($column, $amount, $extraTrustedData);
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
