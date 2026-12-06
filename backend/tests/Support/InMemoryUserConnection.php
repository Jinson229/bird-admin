<?php

declare(strict_types=1);

namespace Tests\Support;

use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Database\Query\Grammars\MySqlGrammar;
use Illuminate\Database\Query\Processors\MySqlProcessor;
use Illuminate\Database\QueryException;
use PDO;
use PDOException;

/**
 * 仅用于无外部 MySQL 环境的 Unit/Feature 测试内存连接，支持 sys_user / sys_dept / sys_menu 多表 CRUD、
 * 事务回滚、唯一索引约束（1062）、条件更新、原子自增、转义 LIKE 筛选、多列稳定排序与分页统计。
 */
final class InMemoryUserConnection extends Connection
{
    /** @var array<int, array<string, mixed>> 兼容既有单测直接访问 sys_user 行集 */
    public array $rows = [];

    /** @var array<int, array<string, mixed>> sys_dept 内存表行集 */
    public array $depts = [];

    /** @var array<int, array<string, mixed>> sys_menu 内存表行集 */
    public array $menus = [];

    public int $autoIncrement = 1;

    public int $deptAutoIncrement = 1;

    public int $menuAutoIncrement = 1;

    /**
     * @var list<array{
     *     rows: array<int, array<string, mixed>>,
     *     depts: array<int, array<string, mixed>>,
     *     menus: array<int, array<string, mixed>>,
     *     autoIncrement: int,
     *     deptAutoIncrement: int,
     *     menuAutoIncrement: int
     * }>
     */
    private array $txSnapshots = [];

    /** @var list<string> */
    public array $executedSql = [];

    /** @var (callable(string, array<int|string, mixed>): void)|null */
    public $beforeUpdateHook = null;

    public function __construct(string $name = 'mysql')
    {
        parent::__construct(null, 'test_db', '', ['name' => $name]);
        $this->queryGrammar = new MySqlGrammar($this);
        $this->postProcessor = new class ($this) extends MySqlProcessor {
            private InMemoryUserConnection $conn;

            public function __construct(InMemoryUserConnection $conn)
            {
                $this->conn = $conn;
            }

            /**
             * @param array<int, mixed> $values
             */
            public function processInsertGetId(Builder $query, $sql, $values, $sequence = null): int
            {
                return $this->conn->insertAndReturnId($sql, $values);
            }
        };
    }

    /**
     * @param array<string, mixed> $row
     */
    public function seedUser(array $row): int
    {
        $id = isset($row['id']) ? (int) $row['id'] : $this->autoIncrement++;
        if ($id >= $this->autoIncrement) {
            $this->autoIncrement = $id + 1;
        }

        $record = array_merge([
            'id' => $id,
            'username' => '',
            'password_hash' => '',
            'nickname' => '',
            'email' => null,
            'phone' => null,
            'dept_id' => null,
            'status' => 1,
            'is_super_admin' => 0,
            'session_version' => 1,
            'remark' => '',
            'last_login_at' => null,
            'last_login_ip' => null,
            'created_at' => '2026-12-04 08:00:00',
            'updated_at' => '2026-12-04 08:00:00',
        ], $row);
        $record['id'] = $id;

        $this->rows[$id] = $record;

        return $id;
    }

    /**
     * @param array<string, mixed> $row
     */
    public function seedDept(array $row): int
    {
        $id = isset($row['id']) ? (int) $row['id'] : $this->deptAutoIncrement++;
        if ($id >= $this->deptAutoIncrement) {
            $this->deptAutoIncrement = $id + 1;
        }

        $record = array_merge([
            'id' => $id,
            'parent_id' => null,
            'ancestors' => '/',
            'name' => '',
            'sort' => 0,
            'status' => 1,
            'remark' => '',
            'created_at' => '2026-12-06 08:00:00',
            'updated_at' => '2026-12-06 08:00:00',
        ], $row);
        $record['id'] = $id;

        $this->depts[$id] = $record;

        return $id;
    }

    /**
     * @param array<string, mixed> $row
     */
    public function seedMenu(array $row): int
    {
        $id = isset($row['id']) ? (int) $row['id'] : $this->menuAutoIncrement++;
        if ($id >= $this->menuAutoIncrement) {
            $this->menuAutoIncrement = $id + 1;
        }

        $record = array_merge([
            'id' => $id,
            'parent_id' => null,
            'code' => '',
            'type' => 1,
            'title' => '',
            'icon' => null,
            'route_path' => null,
            'permission_code' => null,
            'sort' => 0,
            'visible' => 1,
            'status' => 1,
            'created_at' => '2026-12-06 08:00:00',
            'updated_at' => '2026-12-06 08:00:00',
        ], $row);
        $record['id'] = $id;

        $this->menus[$id] = $record;

        return $id;
    }

    /**
     * @template TReturn
     * @param \Closure(Connection): TReturn $callback
     * @param int $attempts
     * @return TReturn
     */
    public function transaction(\Closure $callback, $attempts = 1): mixed
    {
        $this->beginTransaction();

        try {
            $result = $callback($this);
            $this->commit();

            return $result;
        } catch (\Throwable $e) {
            $this->rollBack();

            throw $e;
        }
    }

    public function beginTransaction(): void
    {
        $this->txSnapshots[] = [
            'rows' => $this->rows,
            'depts' => $this->depts,
            'menus' => $this->menus,
            'autoIncrement' => $this->autoIncrement,
            'deptAutoIncrement' => $this->deptAutoIncrement,
            'menuAutoIncrement' => $this->menuAutoIncrement,
        ];
        $this->transactions++;
        $this->transactionsManager?->begin($this->getName() ?? 'mysql', $this->transactions);
    }

    public function commit(): void
    {
        $levelBeingCommitted = $this->transactions;
        if ($this->transactions >= 1) {
            array_pop($this->txSnapshots);
        }

        $this->transactions = max(0, $this->transactions - 1);
        $this->transactionsManager?->commit($this->getName() ?? 'mysql', $levelBeingCommitted, $this->transactions);
    }

    public function rollBack($toLevel = null): void
    {
        $targetLevel = $toLevel === null ? max(0, $this->transactions - 1) : (int) $toLevel;
        while ($this->transactions > $targetLevel && $this->txSnapshots !== []) {
            $snapshot = array_pop($this->txSnapshots);
            $this->rows = $snapshot['rows'];
            $this->depts = $snapshot['depts'];
            $this->menus = $snapshot['menus'];
            $this->autoIncrement = $snapshot['autoIncrement'];
            $this->deptAutoIncrement = $snapshot['deptAutoIncrement'];
            $this->menuAutoIncrement = $snapshot['menuAutoIncrement'];
            $this->transactions--;
        }
        $this->transactionsManager?->rollback($this->getName() ?? 'mysql', $this->transactions);
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    public function insertAndReturnId(string $query, array $bindings): int
    {
        $this->executedSql[] = $query;
        $table = $this->detectTableName($query);
        $record = $this->extractInsertColumns($query, $bindings);

        if ($table === 'sys_dept') {
            $parentKey = isset($record['parent_id']) ? (int) $record['parent_id'] : 0;
            $name = mb_strtolower((string) ($record['name'] ?? ''));
            foreach ($this->depts as $existing) {
                $existingParentKey = isset($existing['parent_id']) ? (int) $existing['parent_id'] : 0;
                if ($existingParentKey === $parentKey && mb_strtolower((string) $existing['name']) === $name) {
                    $this->throwDuplicateKey($query, $bindings, "uk_sys_dept_parent_name:{$parentKey}:{$name}");
                }
            }

            return $this->seedDept($record);
        }

        if ($table === 'sys_menu') {
            $code = (string) ($record['code'] ?? '');
            foreach ($this->menus as $existing) {
                if ((string) $existing['code'] === $code) {
                    $this->throwDuplicateKey($query, $bindings, "uk_sys_menu_code:{$code}");
                }
            }

            return $this->seedMenu($record);
        }

        $username = strtolower((string) ($record['username'] ?? ''));
        foreach ($this->rows as $existing) {
            if (strtolower((string) $existing['username']) === $username) {
                $this->throwDuplicateKey($query, $bindings, "uk_sys_user_username:{$username}");
            }
        }

        return $this->seedUser($record);
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    public function insert($query, $bindings = []): bool
    {
        $this->insertAndReturnId($query, $bindings);

        return true;
    }

    /**
     * @param array<int|string, mixed> $bindings
     * @param array<int|string, mixed> $fetchUsing
     * @return array<int, object>
     */
    public function select($query, $bindings = [], $useReadPdo = true, array $fetchUsing = []): array
    {
        $this->executedSql[] = $query;
        $table = $this->detectTableName($query);
        $filtered = $this->filterRows($table, $query, $bindings);

        if (preg_match('/select\s+exists\(/i', $query) === 1) {
            return [(object) ['exists' => $filtered !== [] ? 1 : 0]];
        }

        if (preg_match('/count\(\*\)\s+as\s+`?aggregate`?/i', $query) === 1) {
            return [(object) ['aggregate' => count($filtered)]];
        }

        $sorted = $this->sortRows($query, $filtered);
        $sliced = $this->sliceRows($query, $sorted);
        $columns = $this->extractSelectColumns($query);

        $result = [];
        foreach ($sliced as $row) {
            $projected = [];
            if ($columns === null) {
                $projected = $row;
            } else {
                foreach ($columns as $col) {
                    $projected[$col] = $row[$col] ?? null;
                }
            }
            $result[] = (object) $projected;
        }

        return $result;
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    public function update($query, $bindings = []): int
    {
        $this->executedSql[] = $query;
        if ($this->beforeUpdateHook !== null) {
            ($this->beforeUpdateHook)($query, $bindings);
        }

        if (preg_match('/^update\s+`?([a-z_]+)`?\s+set\s+(.*?)\s+where\s+(.*)$/i', $query, $matches) !== 1) {
            return 0;
        }

        $table = $matches[1];
        $setClause = $matches[2];
        $whereClause = $matches[3];
        $setParts = array_map('trim', explode(',', $setClause));

        $bindingIdx = 0;
        $assignments = [];
        $increments = [];

        foreach ($setParts as $part) {
            if (preg_match('/`?([a-z_]+)`?\s*=\s*`?([a-z_]+)`?\s*\+\s*(\d+)/i', $part, $m) === 1) {
                $increments[$m[1]] = (int) $m[3];
                continue;
            }
            if (preg_match('/`?([a-z_]+)`?\s*=\s*\?/i', $part, $m) === 1) {
                $assignments[$m[1]] = $bindings[$bindingIdx] ?? null;
                $bindingIdx++;
            }
        }

        $whereBindings = array_slice($bindings, $bindingIdx);
        $matched = $this->filterRows($table, sprintf('select * from `%s` where %s', $table, $whereClause), $whereBindings);

        $affected = 0;
        foreach ($matched as $row) {
            $id = (int) $row['id'];
            if ($table === 'sys_dept') {
                foreach ($assignments as $col => $val) {
                    $this->depts[$id][$col] = $val;
                }
                $affected++;
                continue;
            }
            if ($table === 'sys_menu') {
                foreach ($assignments as $col => $val) {
                    $this->menus[$id][$col] = $val;
                }
                $affected++;
                continue;
            }

            foreach ($increments as $col => $delta) {
                $this->rows[$id][$col] = ((int) ($this->rows[$id][$col] ?? 0)) + $delta;
            }
            foreach ($assignments as $col => $val) {
                $this->rows[$id][$col] = $val;
            }
            $affected++;
        }

        return $affected;
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    public function delete($query, $bindings = []): int
    {
        $this->executedSql[] = $query;
        $table = $this->detectTableName($query);
        if (preg_match('/where\s+(.*)$/i', $query, $matches) !== 1) {
            return 0;
        }

        $matched = $this->filterRows($table, sprintf('select * from `%s` where %s', $table, $matches[1]), $bindings);
        $deleted = 0;
        foreach ($matched as $row) {
            $id = (int) $row['id'];
            if ($table === 'sys_dept' && isset($this->depts[$id])) {
                unset($this->depts[$id]);
                $deleted++;
            } elseif ($table === 'sys_menu' && isset($this->menus[$id])) {
                unset($this->menus[$id]);
                $deleted++;
            } elseif ($table === 'sys_user' && isset($this->rows[$id])) {
                unset($this->rows[$id]);
                $deleted++;
            }
        }

        return $deleted;
    }

    public function getPdo(): PDO
    {
        throw new \LogicException('InMemoryUserConnection has no PDO');
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function tableRows(string $table): array
    {
        return match ($table) {
            'sys_dept' => $this->depts,
            'sys_menu' => $this->menus,
            default => $this->rows,
        };
    }

    private function detectTableName(string $query): string
    {
        if (preg_match('/(?:from|into|update)\s+`?(sys_dept|sys_menu|sys_user)`?/i', $query, $m) === 1) {
            return strtolower($m[1]);
        }

        return 'sys_user';
    }

    /**
     * @param array<int|string, mixed> $bindings
     */
    private function throwDuplicateKey(string $query, array $bindings, string $detail): never
    {
        $pdoEx = new PDOException(
            "SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry '{$detail}'",
            23000
        );
        $pdoEx->errorInfo = ['23000', 1062, "Duplicate entry '{$detail}'"];

        throw new QueryException($this->getName() ?? 'mysql', $query, $bindings, $pdoEx);
    }

    /**
     * @param array<int|string, mixed> $bindings
     * @return array<string, mixed>
     */
    private function extractInsertColumns(string $query, array $bindings): array
    {
        $record = [];
        if (preg_match('/\(([^)]+)\)\s+values\s*\(/i', $query, $matches) === 1) {
            $cols = array_map(static fn(string $c): string => trim($c, ' `'), explode(',', $matches[1]));
            foreach ($cols as $idx => $col) {
                $record[$col] = $bindings[$idx] ?? null;
            }
        }

        return $record;
    }

    /**
     * @return list<string>|null
     */
    private function extractSelectColumns(string $query): ?array
    {
        if (preg_match('/^select\s+(.*?)\s+from\s+/i', $query, $matches) !== 1) {
            return null;
        }

        $raw = trim($matches[1]);
        if ($raw === '*') {
            return null;
        }

        $cols = [];
        foreach (explode(',', $raw) as $item) {
            $clean = trim($item);
            if (str_contains($clean, '.')) {
                $parts = explode('.', $clean);
                $clean = end($parts);
            }
            $cols[] = trim($clean, ' `');
        }

        return $cols;
    }

    /**
     * @param array<int|string, mixed> $bindings
     * @return list<array<string, mixed>>
     */
    private function filterRows(string $table, string $query, array $bindings): array
    {
        $sourceRows = $this->tableRows($table);
        $whereSql = '';
        if (preg_match('/where\s+(.*?)(?:\s+order\s+by|\s+limit|\s+for\s+update|\s+for\s+share|\s+lock\s+in\s+share\s+mode|\)\s+as\s+`?exists`?|$)/i', $query, $matches) === 1) {
            $whereSql = trim($matches[1]);
        }

        if ($whereSql === '') {
            return array_values($sourceRows);
        }

        $clauses = preg_split('/\s+and\s+/i', $whereSql) ?: [];
        $bindingIdx = 0;
        $conditions = [];

        foreach ($clauses as $clause) {
            $trimmed = trim($clause);
            while (str_starts_with($trimmed, '(') && str_ends_with($trimmed, ')')) {
                $trimmed = trim(substr($trimmed, 1, -1));
            }
            if (preg_match('/`?([a-z_]+)`?\s+is\s+null$/i', $trimmed, $m) === 1) {
                $conditions[] = ['type' => 'null', 'col' => $m[1], 'val' => null];
                continue;
            }
            if (preg_match('/`?([a-z_]+)`?\s+in\s*\(([^)]+)\)/i', $trimmed, $m) === 1) {
                $placeholderCount = substr_count($m[2], '?');
                $vals = array_slice($bindings, $bindingIdx, $placeholderCount);
                $bindingIdx += $placeholderCount;
                $conditions[] = ['type' => 'in', 'col' => $m[1], 'val' => $vals];
                continue;
            }
            if (preg_match('/`?([a-z_]+)`?\s+like\s+\?/i', $trimmed, $m) === 1) {
                $val = (string) ($bindings[$bindingIdx] ?? '');
                $bindingIdx++;
                $conditions[] = ['type' => 'like', 'col' => $m[1], 'val' => $val];
                continue;
            }
            if (preg_match('/`?([a-z_]+)`?\s*=\s*\?/i', $trimmed, $m) === 1) {
                $val = $bindings[$bindingIdx] ?? null;
                $bindingIdx++;
                $conditions[] = ['type' => 'eq', 'col' => $m[1], 'val' => $val];
            }
        }

        $result = [];
        foreach ($sourceRows as $row) {
            $ok = true;
            foreach ($conditions as $cond) {
                $col = $cond['col'];
                $rowVal = $row[$col] ?? null;

                if ($cond['type'] === 'null') {
                    if ($rowVal !== null) {
                        $ok = false;
                        break;
                    }
                } elseif ($cond['type'] === 'in') {
                    /** @var list<mixed> $allowed */
                    $allowed = $cond['val'];
                    $found = false;
                    foreach ($allowed as $candidate) {
                        if ((string) $candidate === (string) $rowVal) {
                            $found = true;
                            break;
                        }
                    }
                    if (!$found) {
                        $ok = false;
                        break;
                    }
                } elseif ($cond['type'] === 'like') {
                    if (!self::matchMysqlLike((string) $rowVal, (string) $cond['val'])) {
                        $ok = false;
                        break;
                    }
                } elseif ($cond['type'] === 'eq') {
                    if ((string) $rowVal !== (string) $cond['val']) {
                        $ok = false;
                        break;
                    }
                }
            }

            if ($ok) {
                $result[] = $row;
            }
        }

        return $result;
    }

    /**
     * 按 MySQL 默认反斜杠转义语义匹配 LIKE 模式（不区分大小写）。
     */
    private static function matchMysqlLike(string $haystack, string $pattern): bool
    {
        $regex = '/^';
        $len = strlen($pattern);
        for ($i = 0; $i < $len; $i++) {
            $ch = $pattern[$i];
            if ($ch === '\\' && $i + 1 < $len) {
                $regex .= preg_quote($pattern[$i + 1], '/');
                $i++;
                continue;
            }
            if ($ch === '%') {
                $regex .= '.*';
                continue;
            }
            if ($ch === '_') {
                $regex .= '.';
                continue;
            }
            $regex .= preg_quote($ch, '/');
        }
        $regex .= '$/iu';

        return preg_match($regex, $haystack) === 1;
    }

    /**
     * @param list<array<string, mixed>> $rows
     * @return list<array<string, mixed>>
     */
    private function sortRows(string $query, array $rows): array
    {
        if (preg_match('/order\s+by\s+(.*?)(?:\s+limit|\s+for\s+update|\s+for\s+share|\s+lock\s+in\s+share\s+mode|$)/i', $query, $matches) !== 1) {
            return $rows;
        }

        $orders = [];
        foreach (explode(',', $matches[1]) as $segment) {
            if (preg_match('/`?([a-z_]+)`?\s+(asc|desc)/i', trim($segment), $m) === 1) {
                $orders[] = [$m[1], strtolower($m[2])];
            }
        }

        if ($orders === []) {
            return $rows;
        }

        usort($rows, static function (array $a, array $b) use ($orders): int {
            foreach ($orders as [$col, $dir]) {
                $va = $a[$col] ?? null;
                $vb = $b[$col] ?? null;
                $cmp = $va <=> $vb;
                if ($cmp !== 0) {
                    return $dir === 'desc' ? -$cmp : $cmp;
                }
            }

            return 0;
        });

        return $rows;
    }

    /**
     * @param list<array<string, mixed>> $rows
     * @return list<array<string, mixed>>
     */
    private function sliceRows(string $query, array $rows): array
    {
        $limit = null;
        $offset = 0;

        if (preg_match('/limit\s+(\d+)(?:\s+offset\s+(\d+))?/i', $query, $matches) === 1) {
            $limit = (int) $matches[1];
            if (isset($matches[2])) {
                $offset = (int) $matches[2];
            }
        }

        if ($limit === null) {
            return $rows;
        }

        return array_values(array_slice($rows, $offset, $limit));
    }
}
