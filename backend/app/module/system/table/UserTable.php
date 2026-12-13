<?php

declare(strict_types=1);

namespace app\module\system\table;

use app\common\database\BaseTable;
use app\common\http\JsonSerializer;
use app\module\system\enum\UserStatus;

/**
 * 管理员账号表 sys_user 的无状态静态表类。
 * 集中维护列常量、脱敏默认查询列（永不含 password_hash）、可写白名单（永不含 id/is_super_admin/session_version）
 * 与受控系统列维护方法。
 *
 * @phpstan-type NormalizedUserRow array{
 *     id: int,
 *     username: string,
 *     nickname: string,
 *     email: string|null,
 *     phone: string|null,
 *     dept_id: int|null,
 *     status: int,
 *     is_super_admin: bool,
 *     remark: string,
 *     last_login_at: string|null,
 *     last_login_ip: string|null,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 * @phpstan-type UserSummaryRow array{
 *     id: int,
 *     username: string,
 *     nickname: string,
 *     status: int,
 *     dept_id: int|null
 * }
 */
final class UserTable extends BaseTable
{
    public const string TABLE = 'sys_user';

    public const string PK = 'id';

    public const string ID = 'id';

    public const string USERNAME = 'username';

    public const string PASSWORD_HASH = 'password_hash';

    public const string NICKNAME = 'nickname';

    public const string EMAIL = 'email';

    public const string PHONE = 'phone';

    public const string DEPT_ID = 'dept_id';

    public const string STATUS = 'status';

    public const string IS_SUPER_ADMIN = 'is_super_admin';

    public const string SESSION_VERSION = 'session_version';

    public const string REMARK = 'remark';

    public const string LAST_LOGIN_AT = 'last_login_at';

    public const string LAST_LOGIN_IP = 'last_login_ip';

    public const string CREATED_AT = 'created_at';

    public const string UPDATED_AT = 'updated_at';

    /**
     * 默认脱敏查询列：永不包含 password_hash 与内部 session_version。
     *
     * @var list<string>
     */
    public const array DEFAULT_COLUMNS = [
        self::ID,
        self::USERNAME,
        self::NICKNAME,
        self::EMAIL,
        self::PHONE,
        self::DEPT_ID,
        self::STATUS,
        self::IS_SUPER_ADMIN,
        self::REMARK,
        self::LAST_LOGIN_AT,
        self::LAST_LOGIN_IP,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /**
     * 认证核验专用列集合（显式按需读取 password_hash 与 session_version）。
     *
     * @var list<string>
     */
    public const array AUTH_COLUMNS = [
        self::ID,
        self::USERNAME,
        self::PASSWORD_HASH,
        self::NICKNAME,
        self::EMAIL,
        self::PHONE,
        self::DEPT_ID,
        self::STATUS,
        self::IS_SUPER_ADMIN,
        self::SESSION_VERSION,
        self::REMARK,
        self::LAST_LOGIN_AT,
        self::LAST_LOGIN_IP,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /**
     * 鉴权上下文缓存装配专用列集合。
     *
     * @var list<string>
     */
    public const array CONTEXT_COLUMNS = [
        self::ID,
        self::STATUS,
        self::IS_SUPER_ADMIN,
        self::SESSION_VERSION,
        self::DEPT_ID,
    ];

    /**
     * 跨模块批量查询脱敏摘要列集合。
     *
     * @var list<string>
     */
    public const array SUMMARY_COLUMNS = [
        self::ID,
        self::USERNAME,
        self::NICKNAME,
        self::STATUS,
        self::DEPT_ID,
    ];

    /**
     * 受控写入白名单：严禁纳入 id、is_super_admin 与 session_version，防表单越权提权。
     *
     * @var list<string>
     */
    public const array WRITABLE_COLUMNS = [
        self::USERNAME,
        self::PASSWORD_HASH,
        self::NICKNAME,
        self::EMAIL,
        self::PHONE,
        self::DEPT_ID,
        self::STATUS,
        self::REMARK,
        self::CREATED_AT,
        self::UPDATED_AT,
    ];

    /**
     * 个人中心自助修改白名单：严禁纳入 username、password_hash、dept_id、status、is_super_admin 与 session_version。
     *
     * @var list<string>
     */
    public const array PROFILE_WRITABLE_COLUMNS = [
        self::NICKNAME,
        self::EMAIL,
        self::PHONE,
        self::REMARK,
        self::UPDATED_AT,
    ];

    /** @var list<string> */
    public const array SORTABLE_COLUMNS = [
        self::ID,
        self::USERNAME,
        self::STATUS,
        self::LAST_LOGIN_AT,
        self::CREATED_AT,
    ];

    /**
     * 规范化管理员行数据：转换日期为 Asia/Shanghai ISO 8601、强转布尔与整型，并剥离敏感列。
     *
     * @param array<string, mixed> $row
     * @return NormalizedUserRow
     */
    public static function normalizeRow(array $row): array
    {
        return [
            'id' => (int) ($row[self::ID] ?? 0),
            'username' => (string) ($row[self::USERNAME] ?? ''),
            'nickname' => (string) ($row[self::NICKNAME] ?? ''),
            'email' => isset($row[self::EMAIL]) ? (string) $row[self::EMAIL] : null,
            'phone' => isset($row[self::PHONE]) ? (string) $row[self::PHONE] : null,
            'dept_id' => isset($row[self::DEPT_ID]) ? (int) $row[self::DEPT_ID] : null,
            'status' => (int) ($row[self::STATUS] ?? UserStatus::DISABLED->value),
            'is_super_admin' => (bool) ((int) ($row[self::IS_SUPER_ADMIN] ?? 0)),
            'remark' => (string) ($row[self::REMARK] ?? ''),
            'last_login_at' => JsonSerializer::formatDateTime($row[self::LAST_LOGIN_AT] ?? null),
            'last_login_ip' => isset($row[self::LAST_LOGIN_IP]) ? (string) $row[self::LAST_LOGIN_IP] : null,
            'created_at' => JsonSerializer::formatDateTime($row[self::CREATED_AT] ?? null),
            'updated_at' => JsonSerializer::formatDateTime($row[self::UPDATED_AT] ?? null),
        ];
    }

    /**
     * 规范化跨模块批量查询的管理员脱敏摘要行。
     *
     * @param array<string, mixed> $row
     * @return UserSummaryRow
     */
    public static function normalizeSummaryRow(array $row): array
    {
        return [
            'id' => (int) ($row[self::ID] ?? 0),
            'username' => (string) ($row[self::USERNAME] ?? ''),
            'nickname' => (string) ($row[self::NICKNAME] ?? ''),
            'status' => (int) ($row[self::STATUS] ?? UserStatus::DISABLED->value),
            'dept_id' => isset($row[self::DEPT_ID]) ? (int) $row[self::DEPT_ID] : null,
        ];
    }

    /**
     * 转义 LIKE 查询中的通配符与转义符，避免输入 % 或 _ 扩大匹配范围。
     */
    public static function escapeLike(string $keyword): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $keyword);
    }

    /**
     * 按规范化用户名拉取登录核验所需完整认证列（含 password_hash 与 session_version）。
     *
     * @return array<string, mixed>|null
     */
    public static function findByUsernameForAuth(string $username): ?array
    {
        $row = self::query(self::AUTH_COLUMNS)
            ->where(self::USERNAME, $username)
            ->first();

        return self::rowToArray($row);
    }

    /**
     * 按主键拉取密码与会话版本核验所需列。
     *
     * @return array<string, mixed>|null
     */
    public static function findByIdForAuth(int $id): ?array
    {
        $row = self::query(self::AUTH_COLUMNS)
            ->where(self::ID, $id)
            ->first();

        return self::rowToArray($row);
    }

    /**
     * 按主键拉取鉴权上下文缓存所需精简列。
     *
     * @return array<string, mixed>|null
     */
    public static function findForAuthContext(int $id): ?array
    {
        $row = self::query(self::CONTEXT_COLUMNS)
            ->where(self::ID, $id)
            ->first();

        return self::rowToArray($row);
    }

    /**
     * 判断指定用户名是否已存在。
     */
    public static function existsByUsername(string $username): bool
    {
        return self::query([self::ID])
            ->where(self::USERNAME, $username)
            ->exists();
    }

    /**
     * 在部门删除事务（已持有 sys_dept 排他锁）内对归属该部门的管理员行加共享锁检查，
     * 与用户绑定时的 sys_dept FOR SHARE -> sys_user 写锁协议协同杜绝悬空 dept_id。
     */
    public static function existsByDeptIdForShare(int $deptId): bool
    {
        $row = self::query([self::ID])
            ->where(self::DEPT_ID, $deptId)
            ->sharedLock()
            ->first();

        return $row !== null;
    }

    /**
     * 批量按 ID 查询管理员脱敏摘要，返回以 ID 为键的映射以防止跨模块 N+1 查询。
     *
     * @param list<int> $ids
     * @return array<int, UserSummaryRow>
     */
    public static function findSummariesByIds(array $ids): array
    {
        $uniqueIds = [];
        foreach ($ids as $id) {
            if ($id > 0) {
                $uniqueIds[$id] = $id;
            }
        }

        if ($uniqueIds === []) {
            return [];
        }

        $rows = self::query(self::SUMMARY_COLUMNS)
            ->whereIn(self::ID, array_values($uniqueIds))
            ->get();

        $indexed = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr === null) {
                continue;
            }
            $summary = self::normalizeSummaryRow($arr);
            $indexed[$summary['id']] = $summary;
        }

        return $indexed;
    }

    /**
     * 在事务内按主键加排他行锁（FOR UPDATE）读取完整认证列，序列化并发登录/改密/状态变更。
     *
     * @return array<string, mixed>|null
     */
    public static function findByIdForUpdate(int $id): ?array
    {
        $row = self::query(self::AUTH_COLUMNS)
            ->where(self::ID, $id)
            ->lockForUpdate()
            ->first();

        return self::rowToArray($row);
    }

    /**
     * 角色排他锁之后按主键共享锁绑定用户，取得稳定的实际归属。
     *
     * @param list<int> $ids
     * @return array<int, array<string, mixed>>
     */
    public static function lockByIdsForShare(array $ids): array
    {
        if ($ids === []) {
            return [];
        }
        $rows = self::query([self::ID, self::DEPT_ID])
            ->whereIn(self::ID, $ids)->orderBy(self::ID, 'asc')->sharedLock()->get();
        $indexed = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr !== null) {
                $indexed[(int) $arr[self::ID]] = $arr;
            }
        }

        return $indexed;
    }

    /**
     * 按主键升序排他锁定全部超级管理员行（无论当前启用还是禁用），
     * 统一锁顺序防死锁，并在锁内返回权威最新状态与当前 dept_id 供并发启用/禁用/编辑/删除保护判定。
     *
     * @return array<int, array{id: int, status: int, is_super_admin: bool, dept_id: int|null}>
     */
    public static function lockAllSuperAdminsForUpdate(): array
    {
        $rows = self::query([self::ID, self::STATUS, self::IS_SUPER_ADMIN, self::DEPT_ID])
            ->where(self::IS_SUPER_ADMIN, 1)
            ->orderBy(self::ID, 'asc')
            ->lockForUpdate()
            ->get();

        $locked = [];
        foreach ($rows as $row) {
            $arr = self::rowToArray($row);
            if ($arr === null) {
                continue;
            }
            $id = (int) ($arr[self::ID] ?? 0);
            $locked[$id] = [
                'id' => $id,
                'status' => (int) ($arr[self::STATUS] ?? UserStatus::DISABLED->value),
                'is_super_admin' => (bool) ((int) ($arr[self::IS_SUPER_ADMIN] ?? 0)),
                'dept_id' => isset($arr[self::DEPT_ID]) ? (int) $arr[self::DEPT_ID] : null,
            ];
        }

        return $locked;
    }

    /**
     * 登录条件更新最近登录时间与 IP：强制校验账号仍启用且 session_version 未并发变更。
     * 当同秒同 IP 值未变化导致未开启 FOUND_ROWS 的连接返回 0 时，通过匹配行复核避免误判冲突。
     */
    public static function updateLoginIfVersionMatches(
        int $id,
        int $expectedSessionVersion,
        string $loginAt,
        string $clientIp,
    ): int {
        $affected = self::updateTrustedWhere(
            [
                self::ID => $id,
                self::STATUS => UserStatus::ENABLED->value,
                self::SESSION_VERSION => $expectedSessionVersion,
            ],
            [
                self::LAST_LOGIN_AT => $loginAt,
                self::LAST_LOGIN_IP => $clientIp,
                self::UPDATED_AT => $loginAt,
            ]
        );

        if ($affected > 0) {
            return $affected;
        }

        // MySQL 未开启 FOUND_ROWS 且同秒同 IP 更新值相同时受影响行数为 0；按主键条件复核是否仍匹配
        $stillMatches = self::query([self::ID])
            ->where(self::ID, $id)
            ->where(self::STATUS, UserStatus::ENABLED->value)
            ->where(self::SESSION_VERSION, $expectedSessionVersion)
            ->exists();

        return $stillMatches ? 1 : 0;
    }

    /**
     * 仅在账号仍启用、session_version 与已核验 password_hash 均未并发变更时原子更新密码并递增版本号，
     * 防止旧改密请求覆盖并发管理员密码重置结果。
     */
    public static function updatePasswordIfMatched(
        int $id,
        int $expectedSessionVersion,
        string $expectedPasswordHash,
        string $newPasswordHash,
        string $updatedAt,
    ): int {
        return self::atomicIncrementWhere(
            [
                self::ID => $id,
                self::STATUS => UserStatus::ENABLED->value,
                self::SESSION_VERSION => $expectedSessionVersion,
                self::PASSWORD_HASH => $expectedPasswordHash,
            ],
            self::SESSION_VERSION,
            1,
            [
                self::PASSWORD_HASH => $newPasswordHash,
                self::UPDATED_AT => $updatedAt,
            ]
        );
    }

    /**
     * 仅按 PROFILE_WRITABLE_COLUMNS 白名单更新启用态管理员的个人基础资料，绝不触碰权限/状态/会话版本列。
     *
     * @param array<string, mixed> $data
     */
    public static function updateProfile(int $id, array $data): int
    {
        $allowed = array_flip(self::PROFILE_WRITABLE_COLUMNS);
        $filtered = [];
        foreach ($data as $column => $value) {
            if (isset($allowed[$column])) {
                $filtered[$column] = $value;
            }
        }

        if ($filtered === []) {
            return 0;
        }

        $affected = self::updateTrustedWhere(
            [
                self::ID => $id,
                self::STATUS => UserStatus::ENABLED->value,
            ],
            $filtered
        );

        if ($affected > 0) {
            return $affected;
        }

        // MySQL 同秒同值更新返回 0 时复核账号是否仍存在且启用
        $stillMatches = self::query([self::ID])
            ->where(self::ID, $id)
            ->where(self::STATUS, UserStatus::ENABLED->value)
            ->exists();

        return $stillMatches ? 1 : 0;
    }

    /**
     * 受控写入启用态超级管理员（仅供 CLI 初始化命令调用，不破坏 HTTP 表单 WRITABLE_COLUMNS 防提权白名单）。
     */
    public static function insertSuperAdmin(
        string $username,
        string $passwordHash,
        string $nickname,
        string $nowDb,
    ): int {
        return self::insertTrustedGetId([
            self::USERNAME => $username,
            self::PASSWORD_HASH => $passwordHash,
            self::NICKNAME => $nickname,
            self::EMAIL => null,
            self::PHONE => null,
            self::DEPT_ID => null,
            self::STATUS => UserStatus::ENABLED->value,
            self::IS_SUPER_ADMIN => 1,
            self::SESSION_VERSION => 1,
            self::REMARK => 'Initialized by system:init-admin',
            self::LAST_LOGIN_AT => null,
            self::LAST_LOGIN_IP => null,
            self::CREATED_AT => $nowDb,
            self::UPDATED_AT => $nowDb,
        ]);
    }

    /**
     * 原子递增目标账号的 session_version，并可同步更新密码哈希或状态等受控系统列。
     *
     * @param array<string, mixed> $extraTrustedData
     */
    public static function incrementSessionVersion(
        int $id,
        string $updatedAt,
        array $extraTrustedData = [],
    ): int {
        $extraTrustedData[self::UPDATED_AT] = $updatedAt;

        return self::atomicIncrementWhere(
            [self::ID => $id],
            self::SESSION_VERSION,
            1,
            $extraTrustedData
        );
    }
}
