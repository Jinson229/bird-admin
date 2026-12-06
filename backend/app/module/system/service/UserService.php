<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\database\TransactionManager;
use app\common\exception\ConflictException;
use app\common\exception\ForbiddenException;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\common\http\JsonSerializer;
use app\module\system\enum\UserStatus;
use app\module\system\table\DeptTable;
use app\module\system\table\UserTable;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\QueryException;
use support\Container;

/**
 * 管理员账号全生命周期管理服务（无状态）。
 * 负责分页筛选排序（含部门子树筛选与批量 dept_name 防 N+1）、统一 sys_dept -> sys_user 锁协议绑定部门、
 * 编辑、重置密码、强制下线、受保护硬删除，以及自身保护、事务行锁防最后超管失锁与非超管操作超管越权拦截。
 *
 * @phpstan-import-type NormalizedUserRow from UserTable
 * @phpstan-import-type UserSummaryRow from UserTable
 * @phpstan-type EnrichedUserRow array{
 *     id: int,
 *     username: string,
 *     nickname: string,
 *     email: string|null,
 *     phone: string|null,
 *     dept_id: int|null,
 *     dept_name: string|null,
 *     status: int,
 *     is_super_admin: bool,
 *     remark: string,
 *     last_login_at: string|null,
 *     last_login_ip: string|null,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 */
final class UserService
{
    private ?RedisSessionStore $sessionStore;

    public function __construct(?RedisSessionStore $sessionStore = null)
    {
        $this->sessionStore = $sessionStore;
    }

    /**
     * 分页查询管理员列表（转义通配符模糊筛选 + 精确状态过滤 + 部门子树/本部门筛选 + 批量装配 dept_name 防 N+1）。
     *
     * @param array{
     *     page: int,
     *     page_size: int,
     *     username: string|null,
     *     nickname: string|null,
     *     status: int|null,
     *     dept_id?: int|null,
     *     include_children?: bool,
     *     sort_by: string|null,
     *     sort_dir: 'asc'|'desc'
     * } $filters
     * @return array{items: list<EnrichedUserRow>, total: int, page: int, page_size: int}
     */
    public function list(array $filters): array
    {
        $query = UserTable::query();

        if ($filters['username'] !== null) {
            $escaped = UserTable::escapeLike($filters['username']);
            $query->where(UserTable::USERNAME, 'like', '%' . $escaped . '%');
        }

        if ($filters['nickname'] !== null) {
            $escaped = UserTable::escapeLike($filters['nickname']);
            $query->where(UserTable::NICKNAME, 'like', '%' . $escaped . '%');
        }

        if ($filters['status'] !== null) {
            $query->where(UserTable::STATUS, $filters['status']);
        }

        $deptId = $filters['dept_id'] ?? null;
        if ($deptId !== null) {
            $includeChildren = $filters['include_children'] ?? true;
            if ($includeChildren) {
                $descendantIds = DeptTable::findDescendantIds($deptId);
                if ($descendantIds === []) {
                    return [
                        'items' => [],
                        'total' => 0,
                        'page' => $filters['page'],
                        'page_size' => $filters['page_size'],
                    ];
                }
                $query->whereIn(UserTable::DEPT_ID, $descendantIds);
            } else {
                $query->where(UserTable::DEPT_ID, $deptId);
            }
        }

        UserTable::applySort($query, $filters['sort_by'], $filters['sort_dir']);
        $paged = UserTable::paginate($query, $filters['page'], $filters['page_size']);

        $normalizedItems = [];
        $deptIds = [];
        foreach ($paged['items'] as $row) {
            $normalized = UserTable::normalizeRow($row);
            $normalizedItems[] = $normalized;
            if ($normalized['dept_id'] !== null) {
                $deptIds[] = $normalized['dept_id'];
            }
        }

        $deptNames = DeptTable::findNamesByIds($deptIds);
        $enrichedItems = [];
        foreach ($normalizedItems as $item) {
            $enrichedItems[] = self::attachDeptName($item, $deptNames);
        }

        return [
            'items' => $enrichedItems,
            'total' => $paged['total'],
            'page' => $paged['page'],
            'page_size' => $paged['page_size'],
        ];
    }

    /**
     * 查询单条管理员脱敏详情（附带 dept_name）；目标不存在抛出 HTTP 404。
     *
     * @return EnrichedUserRow
     */
    public function detail(int $id): array
    {
        $row = UserTable::find($id);
        if ($row === null) {
            throw new NotFoundException('Admin user not found');
        }

        $normalized = UserTable::normalizeRow($row);
        $deptNames = $normalized['dept_id'] !== null
            ? DeptTable::findNamesByIds([$normalized['dept_id']])
            : [];

        return self::attachDeptName($normalized, $deptNames);
    }

    /**
     * 创建普通管理员（强制可写白名单、默认 is_super_admin=false）：
     * 若指定非空 dept_id，遵循 sys_dept FOR SHARE -> sys_user 锁顺序核验部门存在（422）且启用（409），
     * 杜绝与并发部门删除交错产生悬空 dept_id；用户名冲突统一返回 HTTP 409。
     *
     * @param array{
     *     username: string,
     *     password: string,
     *     nickname: string,
     *     dept_id?: int|null,
     *     email: string|null,
     *     phone: string|null,
     *     remark: string,
     *     status: int
     * } $input
     * @return EnrichedUserRow
     */
    public function create(array $input): array
    {
        $deptId = $input['dept_id'] ?? null;
        $nowDb = $this->nowDbString();
        $passwordHash = password_hash($input['password'], PASSWORD_DEFAULT);

        try {
            /** @var int $newId */
            $newId = TransactionManager::run(static function () use ($input, $deptId, $passwordHash, $nowDb): int {
                // 统一锁协议：先对目标部门加 FOR SHARE 共享锁核验存在与启用态，再检查用户名并写入 sys_user
                if ($deptId !== null) {
                    $lockedDept = DeptTable::lockByIdForShare($deptId);
                    if ($lockedDept === null) {
                        throw new ValidationException('Selected department does not exist.', [
                            'dept_id' => ['The selected department does not exist.'],
                        ]);
                    }
                    if ((int) ($lockedDept[DeptTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                        throw new ConflictException('Cannot assign an administrator to a disabled department');
                    }
                }

                if (UserTable::existsByUsername($input['username'])) {
                    throw new ConflictException('Username already exists');
                }

                return (int) UserTable::insertGetId([
                    UserTable::USERNAME => $input['username'],
                    UserTable::PASSWORD_HASH => $passwordHash,
                    UserTable::NICKNAME => $input['nickname'],
                    UserTable::EMAIL => $input['email'],
                    UserTable::PHONE => $input['phone'],
                    UserTable::DEPT_ID => $deptId,
                    UserTable::STATUS => $input['status'],
                    UserTable::REMARK => $input['remark'],
                    UserTable::CREATED_AT => $nowDb,
                    UserTable::UPDATED_AT => $nowDb,
                ]);
            });
        } catch (QueryException $e) {
            if (BaseTable::isDuplicateKeyException($e)) {
                throw new ConflictException('Username already exists', 40900, $e);
            }

            throw $e;
        }

        return $this->detail($newId);
    }

    /**
     * 编辑管理员资料、部门归属与状态：
     * - 未传 dept_id 保持原值；传 null 清空；变更至新非空部门时遵循 sys_dept FOR SHARE -> sys_user 锁协议核验存在（422）与启用（409）；
     * - 原部门已禁用但本次未改变 dept_id 时允许成功保存其他资料；
     * - 禁用时在事务内递增 session_version 并于响应前同步全量吊销会话。
     *
     * @param array{
     *     nickname: string,
     *     status: int,
     *     has_dept_id?: bool,
     *     dept_id?: int|null,
     *     has_email: bool,
     *     email: string|null,
     *     has_phone: bool,
     *     phone: string|null,
     *     has_remark: bool,
     *     remark: string
     * } $input
     * @return EnrichedUserRow
     */
    public function update(AuthContext $actor, int $id, array $input): array
    {
        $nowDb = $this->nowDbString();
        $targetStatus = $input['status'];
        $hasDeptId = $input['has_dept_id'] ?? false;
        $requestedDeptId = $hasDeptId ? ($input['dept_id'] ?? null) : null;

        $shouldRevokeAll = TransactionManager::run(static function () use ($actor, $id, $input, $targetStatus, $hasDeptId, $requestedDeptId, $nowDb): bool {
            // 统一锁协议：若请求传入非空 dept_id，在获取任何 sys_user 行锁之前先对目标部门加 FOR SHARE 锁
            $lockedTargetDept = null;
            if ($hasDeptId && $requestedDeptId !== null) {
                $lockedTargetDept = DeptTable::lockByIdForShare($requestedDeptId);
            }

            $probe = UserTable::find($id, [UserTable::ID, UserTable::IS_SUPER_ADMIN]);
            if ($probe === null) {
                throw new NotFoundException('Admin user not found');
            }

            $targetIsSuperAdmin = (bool) ((int) ($probe[UserTable::IS_SUPER_ADMIN] ?? 0));
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);

            if ($targetStatus === UserStatus::DISABLED->value && (int) $actor->userId() === $id) {
                throw new ConflictException('Cannot disable your own account');
            }

            if ($targetIsSuperAdmin) {
                // 涉及超级管理员启用或禁用时，一律按主键升序排他锁定全部超管行，避免状态交错或死锁
                $lockedSupers = UserTable::lockAllSuperAdminsForUpdate();
                if (!isset($lockedSupers[$id])) {
                    throw new NotFoundException('Admin user not found');
                }

                $targetCurrentStatus = $lockedSupers[$id]['status'];
                $targetCurrentDeptId = $lockedSupers[$id]['dept_id'];
                $enabledSuperCount = self::countEnabledInLockedSupers($lockedSupers);
                if (
                    $targetStatus === UserStatus::DISABLED->value
                    && $targetCurrentStatus === UserStatus::ENABLED->value
                    && $enabledSuperCount <= 1
                ) {
                    throw new ConflictException('Cannot disable the last enabled super admin');
                }
            } else {
                $lockedTarget = UserTable::findByIdForUpdate($id);
                if ($lockedTarget === null) {
                    throw new NotFoundException('Admin user not found');
                }
                $targetCurrentStatus = (int) ($lockedTarget[UserTable::STATUS] ?? UserStatus::DISABLED->value);
                $targetCurrentDeptId = isset($lockedTarget[UserTable::DEPT_ID]) ? (int) $lockedTarget[UserTable::DEPT_ID] : null;
            }

            $updateData = [
                UserTable::NICKNAME => $input['nickname'],
                UserTable::STATUS => $targetStatus,
                UserTable::UPDATED_AT => $nowDb,
            ];

            if ($hasDeptId) {
                if ($requestedDeptId === null) {
                    $updateData[UserTable::DEPT_ID] = null;
                } elseif ($requestedDeptId !== $targetCurrentDeptId) {
                    // 仅当真正切换到新的非空部门时校验目标部门存在（422）与启用态（409）；保留原禁用部门不变时允许保存其他资料
                    if ($lockedTargetDept === null) {
                        throw new ValidationException('Selected department does not exist.', [
                            'dept_id' => ['The selected department does not exist.'],
                        ]);
                    }
                    if ((int) ($lockedTargetDept[DeptTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                        throw new ConflictException('Cannot assign an administrator to a disabled department');
                    }
                    $updateData[UserTable::DEPT_ID] = $requestedDeptId;
                }
            }

            if ($input['has_email']) {
                $updateData[UserTable::EMAIL] = $input['email'];
            }
            if ($input['has_phone']) {
                $updateData[UserTable::PHONE] = $input['phone'];
            }
            if ($input['has_remark']) {
                $updateData[UserTable::REMARK] = $input['remark'];
            }

            UserTable::updateById($id, $updateData);

            // 禁用账号或保持禁用态时递增 session_version，阻断旧令牌在任何缓存异常场景下复活
            if ($targetStatus === UserStatus::DISABLED->value) {
                if ($targetCurrentStatus === UserStatus::ENABLED->value) {
                    UserTable::incrementSessionVersion($id, $nowDb);
                }

                return true;
            }

            return false;
        });

        // 事务已提交，响应前同步清理 Redis；失败直抛 HTTP 503
        if ($shouldRevokeAll) {
            $this->resolveSessionStore()->revokeAllForUser($id);
        } else {
            $this->resolveSessionStore()->invalidateUserContext($id);
        }

        return $this->detail($id);
    }

    /**
     * 重置目标管理员密码：事务内更新哈希并递增 session_version，随后同步全量吊销全部在线会话。
     */
    public function resetPassword(AuthContext $actor, int $id, string $newPassword): void
    {
        $nowDb = $this->nowDbString();
        $newHash = password_hash($newPassword, PASSWORD_DEFAULT);

        TransactionManager::run(static function () use ($actor, $id, $newHash, $nowDb): void {
            $existing = UserTable::find($id);
            if ($existing === null) {
                throw new NotFoundException('Admin user not found');
            }

            $targetIsSuperAdmin = (bool) ((int) ($existing[UserTable::IS_SUPER_ADMIN] ?? 0));
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);

            UserTable::incrementSessionVersion($id, $nowDb, [
                UserTable::PASSWORD_HASH => $newHash,
            ]);
        });

        $this->resolveSessionStore()->revokeAllForUser($id);
    }

    /**
     * 强制下线目标管理员：事务内递增 session_version，随后同步清空全部活跃令牌与权限缓存。
     */
    public function kick(AuthContext $actor, int $id): void
    {
        $nowDb = $this->nowDbString();

        TransactionManager::run(static function () use ($actor, $id, $nowDb): void {
            $existing = UserTable::find($id);
            if ($existing === null) {
                throw new NotFoundException('Admin user not found');
            }

            $targetIsSuperAdmin = (bool) ((int) ($existing[UserTable::IS_SUPER_ADMIN] ?? 0));
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);

            UserTable::incrementSessionVersion($id, $nowDb);
        });

        $this->resolveSessionStore()->revokeAllForUser($id);
    }

    /**
     * 受保护硬删除目标管理员（禁删自己、事务行锁禁删最后一名启用超管、非超管禁删超管），
     * 删除提交后同步清空全部活跃令牌与权限缓存。
     */
    public function delete(AuthContext $actor, int $id): void
    {
        if ((int) $actor->userId() === $id) {
            throw new ConflictException('Cannot delete your own account');
        }

        TransactionManager::run(static function () use ($actor, $id): void {
            $probe = UserTable::find($id, [UserTable::ID, UserTable::IS_SUPER_ADMIN]);
            if ($probe === null) {
                throw new NotFoundException('Admin user not found');
            }

            $targetIsSuperAdmin = (bool) ((int) ($probe[UserTable::IS_SUPER_ADMIN] ?? 0));
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);

            if ($targetIsSuperAdmin) {
                // 删除任意超级管理员（即使未锁快照曾为禁用态）均须先锁定全部超管并读取最新权威状态
                $lockedSupers = UserTable::lockAllSuperAdminsForUpdate();
                if (!isset($lockedSupers[$id])) {
                    throw new NotFoundException('Admin user not found');
                }

                $targetStatus = $lockedSupers[$id]['status'];
                $enabledSuperCount = self::countEnabledInLockedSupers($lockedSupers);
                if ($targetStatus === UserStatus::ENABLED->value && $enabledSuperCount <= 1) {
                    throw new ConflictException('Cannot delete the last enabled super admin');
                }
            } else {
                $lockedTarget = UserTable::findByIdForUpdate($id);
                if ($lockedTarget === null) {
                    throw new NotFoundException('Admin user not found');
                }
            }

            UserTable::deleteById($id);
        });

        $this->resolveSessionStore()->revokeAllForUser($id);
    }

    /**
     * 跨模块批量查询管理员脱敏摘要，单次 SQL 查询防止 N+1。
     *
     * @param list<int> $ids
     * @return array<int, UserSummaryRow>
     */
    public function findSummariesByIds(array $ids): array
    {
        return UserTable::findSummariesByIds($ids);
    }

    private static function assertCanOperateTarget(AuthContext $actor, bool $targetIsSuperAdmin): void
    {
        if ($targetIsSuperAdmin && !$actor->isSuperAdmin()) {
            throw new ForbiddenException('Only a super admin can modify a super admin account');
        }
    }

    /**
     * @param NormalizedUserRow $normalized
     * @param array<int, string> $deptNames
     * @return EnrichedUserRow
     */
    private static function attachDeptName(array $normalized, array $deptNames): array
    {
        $deptId = $normalized['dept_id'];

        return [
            'id' => $normalized['id'],
            'username' => $normalized['username'],
            'nickname' => $normalized['nickname'],
            'email' => $normalized['email'],
            'phone' => $normalized['phone'],
            'dept_id' => $deptId,
            'dept_name' => $deptId !== null ? ($deptNames[$deptId] ?? null) : null,
            'status' => $normalized['status'],
            'is_super_admin' => $normalized['is_super_admin'],
            'remark' => $normalized['remark'],
            'last_login_at' => $normalized['last_login_at'],
            'last_login_ip' => $normalized['last_login_ip'],
            'created_at' => $normalized['created_at'],
            'updated_at' => $normalized['updated_at'],
        ];
    }

    /**
     * @param array<int, array{id: int, status: int, is_super_admin: bool, dept_id: int|null}> $lockedSupers
     */
    private static function countEnabledInLockedSupers(array $lockedSupers): int
    {
        $enabled = 0;
        foreach ($lockedSupers as $item) {
            if ($item['status'] === UserStatus::ENABLED->value) {
                $enabled++;
            }
        }

        return $enabled;
    }

    private function resolveSessionStore(): RedisSessionStore
    {
        if ($this->sessionStore !== null) {
            return $this->sessionStore;
        }

        $resolved = Container::get(RedisSessionStore::class);
        if ($resolved instanceof RedisSessionStore) {
            return $resolved;
        }

        return new RedisSessionStore();
    }

    private function nowDbString(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)))
            ->format('Y-m-d H:i:s');
    }
}
