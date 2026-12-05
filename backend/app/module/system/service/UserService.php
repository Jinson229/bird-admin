<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\AuthContext;
use app\common\database\TransactionManager;
use app\common\exception\ConflictException;
use app\common\exception\ForbiddenException;
use app\common\exception\NotFoundException;
use app\common\http\JsonSerializer;
use app\module\system\enum\UserStatus;
use app\module\system\table\UserTable;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\QueryException;
use support\Container;

/**
 * 管理员账号全生命周期管理服务（无状态）。
 * 负责分页筛选排序、创建与唯一索引冲突映射、编辑、重置密码、强制下线、受保护硬删除，
 * 以及自身保护、事务行锁防最后超管失锁与非超管操作超管越权拦截。
 *
 * @phpstan-import-type NormalizedUserRow from UserTable
 * @phpstan-import-type UserSummaryRow from UserTable
 */
final class UserService
{
    private ?RedisSessionStore $sessionStore;

    public function __construct(?RedisSessionStore $sessionStore = null)
    {
        $this->sessionStore = $sessionStore;
    }

    /**
     * 分页查询管理员列表（转义通配符模糊筛选 + 精确状态过滤 + 白名单与主键次级稳定排序）。
     *
     * @param array{
     *     page: int,
     *     page_size: int,
     *     username: string|null,
     *     nickname: string|null,
     *     status: int|null,
     *     sort_by: string|null,
     *     sort_dir: 'asc'|'desc'
     * } $filters
     * @return array{items: list<NormalizedUserRow>, total: int, page: int, page_size: int}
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

        UserTable::applySort($query, $filters['sort_by'], $filters['sort_dir']);
        $paged = UserTable::paginate($query, $filters['page'], $filters['page_size']);

        $normalizedItems = [];
        foreach ($paged['items'] as $row) {
            $normalizedItems[] = UserTable::normalizeRow($row);
        }

        return [
            'items' => $normalizedItems,
            'total' => $paged['total'],
            'page' => $paged['page'],
            'page_size' => $paged['page_size'],
        ];
    }

    /**
     * 查询单条管理员脱敏详情；目标不存在抛出 HTTP 404。
     *
     * @return NormalizedUserRow
     */
    public function detail(int $id): array
    {
        $row = UserTable::find($id);
        if ($row === null) {
            throw new NotFoundException('Admin user not found');
        }

        return UserTable::normalizeRow($row);
    }

    /**
     * 创建普通管理员（强制可写白名单、默认 is_super_admin=false、dept_id=null），
     * 用户名冲突（前置查重或并发撞唯一索引 1062）统一返回 HTTP 409。
     *
     * @param array{
     *     username: string,
     *     password: string,
     *     nickname: string,
     *     email: string|null,
     *     phone: string|null,
     *     remark: string,
     *     status: int
     * } $input
     * @return NormalizedUserRow
     */
    public function create(array $input): array
    {
        if (UserTable::existsByUsername($input['username'])) {
            throw new ConflictException('Username already exists');
        }

        $nowDb = $this->nowDbString();
        $payload = [
            UserTable::USERNAME => $input['username'],
            UserTable::PASSWORD_HASH => password_hash($input['password'], PASSWORD_DEFAULT),
            UserTable::NICKNAME => $input['nickname'],
            UserTable::EMAIL => $input['email'],
            UserTable::PHONE => $input['phone'],
            UserTable::DEPT_ID => null,
            UserTable::STATUS => $input['status'],
            UserTable::REMARK => $input['remark'],
            UserTable::CREATED_AT => $nowDb,
            UserTable::UPDATED_AT => $nowDb,
        ];

        try {
            $newId = UserTable::insertGetId($payload);
        } catch (QueryException $e) {
            if (self::isDuplicateKeyException($e)) {
                throw new ConflictException('Username already exists', 40900, $e);
            }

            throw $e;
        }

        return $this->detail($newId);
    }

    /**
     * 编辑管理员资料与状态；禁用时在事务内递增 session_version 并于响应前同步全量吊销会话。
     *
     * @param array{
     *     nickname: string,
     *     status: int,
     *     has_email: bool,
     *     email: string|null,
     *     has_phone: bool,
     *     phone: string|null,
     *     has_remark: bool,
     *     remark: string
     * } $input
     * @return NormalizedUserRow
     */
    public function update(AuthContext $actor, int $id, array $input): array
    {
        $nowDb = $this->nowDbString();
        $targetStatus = $input['status'];

        $shouldRevokeAll = TransactionManager::run(static function () use ($actor, $id, $input, $targetStatus, $nowDb): bool {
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
            }

            $updateData = [
                UserTable::NICKNAME => $input['nickname'],
                UserTable::STATUS => $targetStatus,
                UserTable::UPDATED_AT => $nowDb,
            ];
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
     * @param array<int, array{id: int, status: int, is_super_admin: bool}> $lockedSupers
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

    private static function isDuplicateKeyException(QueryException $e): bool
    {
        $sqlState = (string) ($e->errorInfo[0] ?? '');
        $driverCode = (int) ($e->errorInfo[1] ?? 0);

        return $sqlState === '23000' && $driverCode === 1062;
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
