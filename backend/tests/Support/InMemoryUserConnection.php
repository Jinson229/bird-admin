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
 * 仅用于无外部 MySQL 环境的 Unit/Feature 测试内存连接，支持 sys_user / sys_dept / sys_menu /
 * sys_role / sys_user_role / sys_role_menu / sys_role_dept / sys_rbac_meta 全表 CRUD、
 * 事务回滚、唯一索引约束（1062）、条件更新、原子自增、括号 OR 分组过滤、转义 LIKE 筛选、多列稳定排序与分页统计。
 */
final class InMemoryUserConnection extends Connection
{
    /** @var array<int, array<string, mixed>> 兼容既有单测直接访问 sys_user 行集 */
    public array $rows = [];

    /** @var array<int, array<string, mixed>> sys_dept 内存表行集 */
    public array $depts = [];

    /** @var array<int, array<string, mixed>> sys_menu 内存表行集 */
    public array $menus = [];

    /** @var array<int, array<string, mixed>> sys_role 内存表行集 */
    public array $roles = [];

    /** @var list<array{user_id: int, role_id: int}> */
    public array $userRoles = [];

    /** @var list<array{role_id: int, menu_id: int}> */
    public array $roleMenus = [];

    /** @var list<array{role_id: int, dept_id: int}> */
    public array $roleDepts = [];

    /** @var array<int, array<string, mixed>> sys_rbac_meta 单行版本表 */
    public array $rbacMeta = [
        1 => ['id' => 1, 'rbac_version' => 1, 'updated_at' => '2026-12-06 08:00:00'],
    ];

    /** @var array<int, array<string, mixed>> ops_login_log 内存表行集 */
    public array $loginLogs = [];

    /** @var array<int, array<string, mixed>> ops_operation_log 内存表行集 */
    public array $operationLogs = [];

    public int $autoIncrement = 1;

    public int $deptAutoIncrement = 1;

    public int $menuAutoIncrement = 1;

    public int $roleAutoIncrement = 1;

    public int $loginLogAutoIncrement = 1;

    public int $operationLogAutoIncrement = 1;

    /**
     * @var list<array{
     *     rows: array<int, array<string, mixed>>,
     *     depts: array<int, array<string, mixed>>,
     *     menus: array<int, array<string, mixed>>,
     *     roles: array<int, array<string, mixed>>,
     *     userRoles: list<array{user_id: int, role_id: int}>,
     *     roleMenus: list<array{role_id: int, menu_id: int}>,
     *     roleDepts: list<array{role_id: int, dept_id: int}>,
     *     rbacMeta: array<int, array<string, mixed>>,
     *     loginLogs: array<int, array<string, mixed>>,
     *     operationLogs: array<int, array<string, mixed>>,
     *     autoIncrement: int,
     *     deptAutoIncrement: int,
     *     menuAutoIncrement: int,
     *     roleAutoIncrement: int,
     *     loginLogAutoIncrement: int,
     *     operationLogAutoIncrement: int
     * }>
     */
    private array $txSnapshots = [];

    /** @var list<string> */
    public array $executedSql = [];

    /** @var (callable(string, array<int|string, mixed>): void)|null */
    public $beforeUpdateHook = null;

    /** @var (callable(string, array<int|string, mixed>): void)|null */
    public $beforeSelectHook = null;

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
     * @param array<string, mixed> $row
     */
    public function seedRole(array $row): int
    {
        $id = isset($row['id']) ? (int) $row['id'] : $this->roleAutoIncrement++;
        if ($id >= $this->roleAutoIncrement) {
            $this->roleAutoIncrement = $id + 1;
        }

        $record = array_merge([
            'id' => $id,
            'code' => '',
            'name' => '',
            'data_scope' => 4,
            'sort' => 0,
            'status' => 1,
            'remark' => '',
            'created_at' => '2026-12-06 08:00:00',
            'updated_at' => '2026-12-06 08:00:00',
        ], $row);
        $record['id'] = $id;

        $this->roles[$id] = $record;

        return $id;
    }

    /**
     * @param array<string, mixed> $row
     */
    public function seedLoginLog(array $row): int
    {
        $id = isset($row['id']) ? (int) $row['id'] : $this->loginLogAutoIncrement++;
        if ($id >= $this->loginLogAutoIncrement) {
            $this->loginLogAutoIncrement = $id + 1;
        }

        $record = array_merge([
            'id' => $id,
            'user_id' => null,
            'username' => '',
            'action' => 'login',
            'status' => 1,
            'reason' => '',
            'client_ip' => '127.0.0.1',
            'user_agent' => '',
            'request_id' => null,
            'created_at' => '2026-12-07 08:00:00',
        ], $row);
        $record['id'] = $id;

        $this->loginLogs[$id] = $record;

        return $id;
    }

    /**
     * @param array<string, mixed> $row
     */
    public function seedOperationLog(array $row): int
    {
        $id = isset($row['id']) ? (int) $row['id'] : $this->operationLogAutoIncrement++;
        if ($id >= $this->operationLogAutoIncrement) {
            $this->operationLogAutoIncrement = $id + 1;
        }

        $record = array_merge([
            'id' => $id,
            'user_id' => null,
            'username' => '',
            'method' => 'POST',
            'path' => '/',
            'route_name' => null,
            'permission_code' => null,
            'action_label' => '',
            'request_query' => null,
            'request_body' => null,
            'http_status' => 200,
            'response_code' => 0,
            'error_message' => '',
            'duration_ms' => 0,
            'client_ip' => '127.0.0.1',
            'user_agent' => '',
            'request_id' => null,
            'created_at' => '2026-12-07 08:00:00',
        ], $row);
        $record['id'] = $id;

        $this->operationLogs[$id] = $record;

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
            'roles' => $this->roles,
            'userRoles' => $this->userRoles,
            'roleMenus' => $this->roleMenus,
            'roleDepts' => $this->roleDepts,
            'rbacMeta' => $this->rbacMeta,
            'loginLogs' => $this->loginLogs,
            'operationLogs' => $this->operationLogs,
            'autoIncrement' => $this->autoIncrement,
            'deptAutoIncrement' => $this->deptAutoIncrement,
            'menuAutoIncrement' => $this->menuAutoIncrement,
            'roleAutoIncrement' => $this->roleAutoIncrement,
            'loginLogAutoIncrement' => $this->loginLogAutoIncrement,
            'operationLogAutoIncrement' => $this->operationLogAutoIncrement,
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
            $this->roles = $snapshot['roles'];
            $this->userRoles = $snapshot['userRoles'];
            $this->roleMenus = $snapshot['roleMenus'];
            $this->roleDepts = $snapshot['roleDepts'];
            $this->rbacMeta = $snapshot['rbacMeta'];
            $this->loginLogs = $snapshot['loginLogs'];
            $this->operationLogs = $snapshot['operationLogs'];
            $this->autoIncrement = $snapshot['autoIncrement'];
            $this->deptAutoIncrement = $snapshot['deptAutoIncrement'];
            $this->menuAutoIncrement = $snapshot['menuAutoIncrement'];
            $this->roleAutoIncrement = $snapshot['roleAutoIncrement'];
            $this->loginLogAutoIncrement = $snapshot['loginLogAutoIncrement'];
            $this->operationLogAutoIncrement = $snapshot['operationLogAutoIncrement'];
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

        if ($table === 'sys_role') {
            $code = strtolower((string) ($record['code'] ?? ''));
            foreach ($this->roles as $existing) {
                if (strtolower((string) $existing['code']) === $code) {
                    $this->throwDuplicateKey($query, $bindings, "uk_sys_role_code:{$code}");
                }
            }

            return $this->seedRole($record);
        }

        if ($table === 'sys_user_role') {
            $uid = (int) ($record['user_id'] ?? 0);
            $rid = (int) ($record['role_id'] ?? 0);
            foreach ($this->userRoles as $existing) {
                if ($existing['user_id'] === $uid && $existing['role_id'] === $rid) {
                    $this->throwDuplicateKey($query, $bindings, "pk_sys_user_role:{$uid}:{$rid}");
                }
            }
            $this->userRoles[] = ['user_id' => $uid, 'role_id' => $rid];

            return $uid;
        }

        if ($table === 'sys_role_menu') {
            $rid = (int) ($record['role_id'] ?? 0);
            $mid = (int) ($record['menu_id'] ?? 0);
            foreach ($this->roleMenus as $existing) {
                if ($existing['role_id'] === $rid && $existing['menu_id'] === $mid) {
                    $this->throwDuplicateKey($query, $bindings, "pk_sys_role_menu:{$rid}:{$mid}");
                }
            }
            $this->roleMenus[] = ['role_id' => $rid, 'menu_id' => $mid];

            return $rid;
        }

        if ($table === 'sys_role_dept') {
            $rid = (int) ($record['role_id'] ?? 0);
            $did = (int) ($record['dept_id'] ?? 0);
            foreach ($this->roleDepts as $existing) {
                if ($existing['role_id'] === $rid && $existing['dept_id'] === $did) {
                    $this->throwDuplicateKey($query, $bindings, "pk_sys_role_dept:{$rid}:{$did}");
                }
            }
            $this->roleDepts[] = ['role_id' => $rid, 'dept_id' => $did];

            return $rid;
        }

        if ($table === 'sys_rbac_meta') {
            $id = (int) ($record['id'] ?? 1);
            $this->rbacMeta[$id] = [
                'id' => $id,
                'rbac_version' => (int) ($record['rbac_version'] ?? 1),
                'updated_at' => (string) ($record['updated_at'] ?? date('Y-m-d H:i:s')),
            ];

            return $id;
        }

        if ($table === 'ops_login_log') {
            return $this->seedLoginLog($record);
        }

        if ($table === 'ops_operation_log') {
            return $this->seedOperationLog($record);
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
        if ($this->beforeSelectHook !== null) {
            ($this->beforeSelectHook)($query, $bindings);
        }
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
            if ($table === 'sys_role') {
                foreach ($assignments as $col => $val) {
                    $this->roles[$id][$col] = $val;
                }
                $affected++;
                continue;
            }
            if ($table === 'sys_rbac_meta') {
                foreach ($increments as $col => $delta) {
                    $this->rbacMeta[$id][$col] = ((int) ($this->rbacMeta[$id][$col] ?? 0)) + $delta;
                }
                foreach ($assignments as $col => $val) {
                    $this->rbacMeta[$id][$col] = $val;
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

        if ($table === 'sys_user_role') {
            $remaining = [];
            foreach ($this->userRoles as $row) {
                $hit = false;
                foreach ($matched as $m) {
                    if ($row['user_id'] === (int) $m['user_id'] && $row['role_id'] === (int) $m['role_id']) {
                        $hit = true;
                        break;
                    }
                }
                if ($hit) {
                    $deleted++;
                } else {
                    $remaining[] = $row;
                }
            }
            $this->userRoles = $remaining;

            return $deleted;
        }

        if ($table === 'sys_role_menu') {
            $remaining = [];
            foreach ($this->roleMenus as $row) {
                $hit = false;
                foreach ($matched as $m) {
                    if ($row['role_id'] === (int) $m['role_id'] && $row['menu_id'] === (int) $m['menu_id']) {
                        $hit = true;
                        break;
                    }
                }
                if ($hit) {
                    $deleted++;
                } else {
                    $remaining[] = $row;
                }
            }
            $this->roleMenus = $remaining;

            return $deleted;
        }

        if ($table === 'sys_role_dept') {
            $remaining = [];
            foreach ($this->roleDepts as $row) {
                $hit = false;
                foreach ($matched as $m) {
                    if ($row['role_id'] === (int) $m['role_id'] && $row['dept_id'] === (int) $m['dept_id']) {
                        $hit = true;
                        break;
                    }
                }
                if ($hit) {
                    $deleted++;
                } else {
                    $remaining[] = $row;
                }
            }
            $this->roleDepts = $remaining;

            return $deleted;
        }

        foreach ($matched as $row) {
            $id = (int) $row['id'];
            if ($table === 'sys_dept' && isset($this->depts[$id])) {
                unset($this->depts[$id]);
                $deleted++;
            } elseif ($table === 'sys_menu' && isset($this->menus[$id])) {
                unset($this->menus[$id]);
                $deleted++;
            } elseif ($table === 'sys_role' && isset($this->roles[$id])) {
                unset($this->roles[$id]);
                $deleted++;
            } elseif ($table === 'ops_login_log' && isset($this->loginLogs[$id])) {
                unset($this->loginLogs[$id]);
                $deleted++;
            } elseif ($table === 'ops_operation_log' && isset($this->operationLogs[$id])) {
                unset($this->operationLogs[$id]);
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
     * @return list<array<string, mixed>>
     */
    private function tableRows(string $table): array
    {
        return match ($table) {
            'sys_dept' => array_values($this->depts),
            'sys_menu' => array_values($this->menus),
            'sys_role' => array_values($this->roles),
            'sys_user_role' => $this->userRoles,
            'sys_role_menu' => $this->roleMenus,
            'sys_role_dept' => $this->roleDepts,
            'sys_rbac_meta' => array_values($this->rbacMeta),
            'ops_login_log' => array_values($this->loginLogs),
            'ops_operation_log' => array_values($this->operationLogs),
            default => array_values($this->rows),
        };
    }

    private function detectTableName(string $query): string
    {
        if (preg_match('/(?:from|into|update)\s+`?(ops_operation_log|ops_login_log|sys_user_role|sys_role_menu|sys_role_dept|sys_rbac_meta|sys_role|sys_dept|sys_menu|sys_user)`?/i', $query, $m) === 1) {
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
     * 支持顶层 AND 及括号内 OR 分组（用于 DataScopeGuard::applyToQuery 生成的 `(dept_id in (?, ?) or id = ?)`）。
     *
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
            return $sourceRows;
        }

        $andClauses = self::splitTopLevelBoolean($whereSql, 'and');
        $bindingIdx = 0;

        /** @var list<list<array{type: string, col: string, val: mixed}>> $andGroups */
        $andGroups = [];
        foreach ($andClauses as $clause) {
            $trimmed = self::stripWrappingParens($clause);
            $orParts = self::splitTopLevelBoolean($trimmed, 'or');
            $group = [];
            foreach ($orParts as $orPart) {
                $parsed = self::parseSingleCondition(self::stripWrappingParens($orPart), $bindings, $bindingIdx);
                if ($parsed !== null) {
                    $group[] = $parsed;
                }
            }
            if ($group !== []) {
                $andGroups[] = $group;
            }
        }

        $result = [];
        foreach ($sourceRows as $row) {
            $allMatch = true;
            foreach ($andGroups as $orGroup) {
                $anyMatch = false;
                foreach ($orGroup as $cond) {
                    if (self::evaluateCondition($row, $cond)) {
                        $anyMatch = true;
                        break;
                    }
                }
                if (!$anyMatch) {
                    $allMatch = false;
                    break;
                }
            }

            if ($allMatch) {
                $result[] = $row;
            }
        }

        return $result;
    }

    private static function stripWrappingParens(string $sql): string
    {
        $trimmed = trim($sql);
        while (str_starts_with($trimmed, '(') && str_ends_with($trimmed, ')')) {
            $depth = 0;
            $wrapsEntire = true;
            $len = strlen($trimmed);
            for ($i = 0; $i < $len; $i++) {
                if ($trimmed[$i] === '(') {
                    $depth++;
                } elseif ($trimmed[$i] === ')') {
                    $depth--;
                    if ($depth === 0 && $i < $len - 1) {
                        $wrapsEntire = false;
                        break;
                    }
                }
            }
            if (!$wrapsEntire) {
                break;
            }
            $trimmed = trim(substr($trimmed, 1, -1));
        }

        return $trimmed;
    }

    /**
     * 按括号深度 0 切分顶层 AND / OR 关键字。
     *
     * @return list<string>
     */
    private static function splitTopLevelBoolean(string $sql, string $keyword): array
    {
        $parts = [];
        $depth = 0;
        $buffer = '';
        $len = strlen($sql);
        $kwLen = strlen($keyword);

        for ($i = 0; $i < $len; $i++) {
            $ch = $sql[$i];
            if ($ch === '(') {
                $depth++;
                $buffer .= $ch;
                continue;
            }
            if ($ch === ')') {
                $depth = max(0, $depth - 1);
                $buffer .= $ch;
                continue;
            }

            if (
                $depth === 0
                && $i > 0
                && ctype_space($sql[$i - 1])
                && $i + $kwLen < $len
                && ctype_space($sql[$i + $kwLen])
                && strtolower(substr($sql, $i, $kwLen)) === $keyword
            ) {
                $parts[] = trim($buffer);
                $buffer = '';
                $i += $kwLen;
                continue;
            }

            $buffer .= $ch;
        }

        if (trim($buffer) !== '') {
            $parts[] = trim($buffer);
        }

        return $parts;
    }

    /**
     * @param array<int|string, mixed> $bindings
     * @return array{type: string, col: string, val: mixed}|null
     */
    private static function parseSingleCondition(string $trimmed, array $bindings, int &$bindingIdx): ?array
    {
        if (preg_match('/(?:`?[a-z_]+`?\.)?`?([a-z_]+)`?\s+is\s+null$/i', $trimmed, $m) === 1) {
            return ['type' => 'null', 'col' => $m[1], 'val' => null];
        }
        if (preg_match('/(?:`?[a-z_]+`?\.)?`?([a-z_]+)`?\s+in\s*\(([^)]+)\)/i', $trimmed, $m) === 1) {
            $placeholderCount = substr_count($m[2], '?');
            $vals = array_slice($bindings, $bindingIdx, $placeholderCount);
            $bindingIdx += $placeholderCount;

            return ['type' => 'in', 'col' => $m[1], 'val' => $vals];
        }
        if (preg_match('/(?:`?[a-z_]+`?\.)?`?([a-z_]+)`?\s+like\s+\?/i', $trimmed, $m) === 1) {
            $val = (string) ($bindings[$bindingIdx] ?? '');
            $bindingIdx++;

            return ['type' => 'like', 'col' => $m[1], 'val' => $val];
        }
        if (preg_match('/(?:`?[a-z_]+`?\.)?`?([a-z_]+)`?\s*(>=|<=|>|<)\s*\?/i', $trimmed, $m) === 1) {
            $val = $bindings[$bindingIdx] ?? null;
            $bindingIdx++;

            return ['type' => $m[2], 'col' => $m[1], 'val' => $val];
        }
        if (preg_match('/(?:`?[a-z_]+`?\.)?`?([a-z_]+)`?\s*=\s*\?/i', $trimmed, $m) === 1) {
            $val = $bindings[$bindingIdx] ?? null;
            $bindingIdx++;

            return ['type' => 'eq', 'col' => $m[1], 'val' => $val];
        }

        return null;
    }

    /**
     * @param array<string, mixed> $row
     * @param array{type: string, col: string, val: mixed} $cond
     */
    private static function evaluateCondition(array $row, array $cond): bool
    {
        $rowVal = $row[$cond['col']] ?? null;

        if ($cond['type'] === 'null') {
            return $rowVal === null;
        }
        if ($cond['type'] === 'in') {
            /** @var list<mixed> $allowed */
            $allowed = $cond['val'];
            if ($rowVal === null) {
                return false;
            }
            foreach ($allowed as $candidate) {
                if ((string) $candidate === (string) $rowVal) {
                    return true;
                }
            }

            return false;
        }
        if ($cond['type'] === 'like') {
            return $rowVal !== null && self::matchMysqlLike((string) $rowVal, (string) $cond['val']);
        }
        if ($cond['type'] === 'eq') {
            return $rowVal !== null && (string) $rowVal === (string) $cond['val'];
        }
        if ($cond['type'] === '>=') {
            return $rowVal !== null && (string) $rowVal >= (string) $cond['val'];
        }
        if ($cond['type'] === '<=') {
            return $rowVal !== null && (string) $rowVal <= (string) $cond['val'];
        }
        if ($cond['type'] === '>') {
            return $rowVal !== null && (string) $rowVal > (string) $cond['val'];
        }
        if ($cond['type'] === '<') {
            return $rowVal !== null && (string) $rowVal < (string) $cond['val'];
        }

        return true;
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
            if (preg_match('/(?:`?[a-z_]+`?\.)?`?([a-z_]+)`?\s+(asc|desc)/i', trim($segment), $m) === 1) {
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
