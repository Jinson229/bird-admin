<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\AuthContext;
use app\common\auth\DataScopeGuard;
use app\common\database\BaseTable;
use app\common\database\TransactionManager;
use app\common\exception\ConflictException;
use app\common\exception\ForbiddenException;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\common\http\JsonSerializer;
use app\common\i18n\Translator;
use app\common\sse\SseNotifier;
use app\module\system\enum\DataScopeType;
use app\module\system\enum\UserStatus;
use app\module\system\table\DeptTable;
use app\module\system\table\MenuTable;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\RoleDeptTable;
use app\module\system\table\RoleMenuTable;
use app\module\system\table\RoleTable;
use app\module\system\table\UserRoleTable;
use app\module\system\table\UserTable;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\QueryException;
use support\Container;

/**
 * 管理员账号全生命周期管理服务（无状态）。
 * 负责 5 档 DataScope 过滤与写入防越权、部门子树与角色筛选、批量装配 dept_name/roles 防 N+1、
 * 统一锁序（sys_dept -> sys_menu -> sys_role -> sys_user -> sys_rbac_meta）绑定部门与多角色、
 * 非超管防权限提升护栏以及自身保护、最后超管保护与强一致会话吊销。
 *
 * @phpstan-import-type NormalizedUserRow from UserTable
 * @phpstan-import-type UserSummaryRow from UserTable
 * @phpstan-import-type RoleSummaryRow from RoleTable
 * @phpstan-type EnrichedUserRow array{
 *     id: int,
 *     username: string,
 *     nickname: string,
 *     email: string|null,
 *     phone: string|null,
 *     dept_id: int|null,
 *     dept_name: string|null,
 *     role_ids: list<int>,
 *     roles: list<RoleSummaryRow>,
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

    private ?RoleService $roleService;

    private ?SseNotifier $sseNotifier;

    public function __construct(
        ?RedisSessionStore $sessionStore = null,
        ?RoleService $roleService = null,
        ?SseNotifier $sseNotifier = null,
    ) {
        $this->sessionStore = $sessionStore;
        $this->roleService = $roleService;
        $this->sseNotifier = $sseNotifier;
    }

    /**
     * 分页查询管理员列表（接入 5 档 DataScopeGuard、转义通配符筛选、部门子树/角色筛选与批量补齐 dept_name/roles 防 N+1）。
     *
     * @param array{
     *     page: int,
     *     page_size: int,
     *     username: string|null,
     *     nickname: string|null,
     *     status: int|null,
     *     dept_id?: int|null,
     *     include_children?: bool,
     *     role_id?: int|null,
     *     sort_by: string|null,
     *     sort_dir: 'asc'|'desc'
     * } $filters
     * @return array{items: list<EnrichedUserRow>, total: int, page: int, page_size: int}
     */
    public function list(array $filters, ?AuthContext $actor = null): array
    {
        $query = UserTable::query();

        if ($actor !== null) {
            DataScopeGuard::applyToQuery($query, $actor, UserTable::DEPT_ID, UserTable::ID);
        }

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

        $roleId = $filters['role_id'] ?? null;
        if ($roleId !== null) {
            $matchedUserIds = UserRoleTable::findUserIdsByRoleId($roleId);
            if ($matchedUserIds === []) {
                return [
                    'items' => [],
                    'total' => 0,
                    'page' => $filters['page'],
                    'page_size' => $filters['page_size'],
                ];
            }
            $query->whereIn(UserTable::ID, $matchedUserIds);
        }

        UserTable::applySort($query, $filters['sort_by'], $filters['sort_dir']);
        $paged = UserTable::paginate($query, $filters['page'], $filters['page_size']);

        $normalizedItems = [];
        $deptIds = [];
        $userIds = [];
        foreach ($paged['items'] as $row) {
            $normalized = UserTable::normalizeRow($row);
            $normalizedItems[] = $normalized;
            $userIds[] = $normalized['id'];
            if ($normalized['dept_id'] !== null) {
                $deptIds[] = $normalized['dept_id'];
            }
        }

        $deptNames = DeptTable::findNamesByIds($deptIds);
        $rolesByUser = $this->resolveRoleService()->findRoleSummariesByUserIds($userIds);
        $enrichedItems = [];
        foreach ($normalizedItems as $item) {
            $enrichedItems[] = self::attachRelations($item, $deptNames, $rolesByUser[$item['id']] ?? []);
        }

        return [
            'items' => $enrichedItems,
            'total' => $paged['total'],
            'page' => $paged['page'],
            'page_size' => $paged['page_size'],
        ];
    }

    /**
     * 查询单条管理员脱敏详情（附带 dept_name、role_ids 与 roles，校验单条数据权限范围）；目标不存在抛 404。
     *
     * @return EnrichedUserRow
     */
    public function detail(int $id, ?AuthContext $actor = null): array
    {
        $row = UserTable::find($id);
        if ($row === null) {
            throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
        }

        $normalized = UserTable::normalizeRow($row);
        if ($actor !== null) {
            DataScopeGuard::assertOwnerOrScope($actor, $normalized['id'], $normalized['dept_id']);
        }

        $deptNames = $normalized['dept_id'] !== null
            ? DeptTable::findNamesByIds([$normalized['dept_id']])
            : [];
        $rolesByUser = $this->resolveRoleService()->findRoleSummariesByUserIds([$normalized['id']]);

        return self::attachRelations($normalized, $deptNames, $rolesByUser[$normalized['id']] ?? []);
    }

    /**
     * 创建普通管理员（强制可写白名单、默认 is_super_admin=false）：
     * - 校验 DataScopeGuard::assertDeptAllowed 防写入越权部门（403）；
     * - 遵守全局锁序 sys_dept (FOR SHARE) -> sys_menu (FOR SHARE) -> sys_role (FOR SHARE) -> sys_user -> sys_rbac_meta；
     * - 核验所选部门与角色存在（422）、启用（409）且未超集提权（403），提交前递增全局 rbac_version。
     *
     * @param array{
     *     username: string,
     *     password: string,
     *     nickname: string,
     *     dept_id?: int|null,
     *     role_ids?: list<int>,
     *     email: string|null,
     *     phone: string|null,
     *     remark: string,
     *     status: int
     * } $input
     * @return EnrichedUserRow
     */
    public function create(array $input, ?AuthContext $actor = null): array
    {
        $deptId = $input['dept_id'] ?? null;
        $roleIds = $input['role_ids'] ?? [];
        $nowDb = $this->nowDbString();
        $passwordHash = password_hash($input['password'], PASSWORD_DEFAULT);

        if ($actor !== null) {
            DataScopeGuard::assertDeptAllowed($actor, $deptId);
        }

        try {
            /** @var int $newId */
            $newId = TransactionManager::run(static function () use ($actor, $input, $deptId, $roleIds, $passwordHash, $nowDb): int {
                $departments = ($actor !== null && !$actor->isSuperAdmin()) ? DeptTable::lockAllForShare() : null;
                // 1. 锁序第 1 环：对目标部门加 FOR SHARE 共享锁核验存在（422）与启用（409）
                if ($deptId !== null) {
                    $lockedDept = DeptTable::lockByIdForShare($deptId);
                    if ($lockedDept === null) {
                        $message = Translator::trans('user.dept_not_found', [], 'system');

                        throw new ValidationException($message, [
                            'dept_id' => [$message],
                        ]);
                    }
                    if ((int) ($lockedDept[DeptTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                        throw new ConflictException(Translator::trans('user.dept_disabled', [], 'system'));
                    }
                }

                // 2. 锁序第 2-3 环：非超管分配角色时先锁菜单 FOR SHARE 支撑防提权，再按主键升序锁目标角色 FOR SHARE
                if ($roleIds !== []) {
                    $lockedMenus = ($actor !== null && !$actor->isSuperAdmin()) ? MenuTable::lockAllForShare() : [];
                    $lockedRoles = RoleTable::lockByIdsForShare($roleIds);
                    self::assertRolesAssignable($actor, $roleIds, $lockedRoles, $lockedMenus, $deptId, $departments);
                }

                // 3. 锁序第 4 环：写 sys_user 与 sys_user_role
                if (UserTable::existsByUsername($input['username'])) {
                    throw new ConflictException(Translator::trans('user.username_exists', [], 'system'));
                }

                $createdId = (int) UserTable::insertGetId([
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

                if ($roleIds !== []) {
                    UserRoleTable::replaceForUser($createdId, $roleIds);
                }
                RbacMetaTable::bumpVersion();

                return $createdId;
            });
        } catch (QueryException $e) {
            if (BaseTable::isDuplicateKeyException($e)) {
                throw new ConflictException(Translator::trans('user.username_exists', [], 'system'), 40900, $e);
            }

            throw $e;
        }

        return $this->detail($newId);
    }

    /**
     * 编辑管理员资料、部门归属、角色列表与状态：
     * - 校验单条数据权限范围、变更部门数据权限范围、禁止非超管改自身角色或赋予超集角色（403）；
     * - 遵守全局锁序 sys_dept -> sys_menu -> sys_role -> sys_user -> sys_rbac_meta；
     * - 未传 dept_id/role_ids 保持原值，原禁用部门/原禁用角色未变动时允许保存其他资料；
     * - 禁用时递增 session_version 并同步全量吊销会话。
     *
     * @param array{
     *     nickname: string,
     *     status: int,
     *     has_dept_id?: bool,
     *     dept_id?: int|null,
     *     has_role_ids?: bool,
     *     role_ids?: list<int>,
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
        $hasRoleIds = $input['has_role_ids'] ?? false;
        $requestedRoleIds = $hasRoleIds ? ($input['role_ids'] ?? []) : [];

        $probedRoleIds = UserRoleTable::findRoleIdsByUserId($id);
        $roleIdsToLock = array_values(array_unique([...$probedRoleIds, ...$requestedRoleIds]));

        $minValidVersionAfterDisable = TransactionManager::run(static function () use (
            $actor,
            $id,
            $input,
            $targetStatus,
            $hasDeptId,
            $requestedDeptId,
            $hasRoleIds,
            $requestedRoleIds,
            $roleIdsToLock,
            $nowDb,
        ): ?int {
            $departments = !$actor->isSuperAdmin() ? DeptTable::lockAllForShare() : null;
            // 1. 锁序第 1 环：若请求传入非空 dept_id，在获取任何下游锁之前先对目标部门加 FOR SHARE 锁
            $lockedTargetDept = null;
            if ($hasDeptId && $requestedDeptId !== null) {
                $lockedTargetDept = DeptTable::lockByIdForShare($requestedDeptId);
            }

            $lockedMenus = !$actor->isSuperAdmin() ? MenuTable::lockAllForShare() : [];
            $lockedRoles = RoleTable::lockByIdsForShare($roleIdsToLock);

            // 3. 锁序第 4 环：锁定目标用户（超管按主键升序锁全部超管防最后超管失锁）
            $probe = UserTable::find($id, [UserTable::ID, UserTable::IS_SUPER_ADMIN]);
            if ($probe === null) {
                throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
            }

            $targetIsSuperAdmin = (bool) ((int) ($probe[UserTable::IS_SUPER_ADMIN] ?? 0));
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);

            if ($targetStatus === UserStatus::DISABLED->value && (int) $actor->userId() === $id) {
                throw new ConflictException(Translator::trans('user.cannot_disable_self', [], 'system'));
            }

            if ($targetIsSuperAdmin) {
                $lockedSupers = UserTable::lockAllSuperAdminsForUpdate();
                if (!isset($lockedSupers[$id])) {
                    throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
                }

                $targetCurrentStatus = $lockedSupers[$id]['status'];
                $targetCurrentDeptId = $lockedSupers[$id]['dept_id'];
                $enabledSuperCount = self::countEnabledInLockedSupers($lockedSupers);
                if (
                    $targetStatus === UserStatus::DISABLED->value
                    && $targetCurrentStatus === UserStatus::ENABLED->value
                    && $enabledSuperCount <= 1
                ) {
                    throw new ConflictException(Translator::trans('user.cannot_disable_last_super_admin', [], 'system'));
                }
            } else {
                $lockedTarget = UserTable::findByIdForUpdate($id);
                if ($lockedTarget === null) {
                    throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
                }
                $targetCurrentStatus = (int) ($lockedTarget[UserTable::STATUS] ?? UserStatus::DISABLED->value);
                $targetCurrentDeptId = isset($lockedTarget[UserTable::DEPT_ID]) ? (int) $lockedTarget[UserTable::DEPT_ID] : null;
            }

            DataScopeGuard::assertOwnerOrScope($actor, $id, $targetCurrentDeptId);
            $currentRoleIds = self::assertCurrentRolesLocked($id, $lockedRoles);
            $sortedRequested = $requestedRoleIds;
            sort($sortedRequested);
            $rolesChanged = $hasRoleIds && $sortedRequested !== $currentRoleIds;
            $deptChanged = $hasDeptId && $requestedDeptId !== $targetCurrentDeptId;
            if ($rolesChanged || $deptChanged || $targetStatus !== $targetCurrentStatus) {
                self::assertTargetRolesCovered($actor, $id, $currentRoleIds, $lockedRoles, $lockedMenus, $targetCurrentDeptId, $departments);
            }
            if ($deptChanged) {
                $finalRoleIds = $hasRoleIds ? $sortedRequested : $currentRoleIds;
                self::assertTargetRolesCovered($actor, $id, $finalRoleIds, $lockedRoles, $lockedMenus, $requestedDeptId, $departments, false);
            }


            $updateData = [
                UserTable::NICKNAME => $input['nickname'],
                UserTable::STATUS => $targetStatus,
                UserTable::UPDATED_AT => $nowDb,
            ];

            $rbacChanged = false;
            if ($hasDeptId && $requestedDeptId !== $targetCurrentDeptId) {
                DataScopeGuard::assertDeptAllowed($actor, $requestedDeptId);
                if ($requestedDeptId === null) {
                    $updateData[UserTable::DEPT_ID] = null;
                } else {
                    if ($lockedTargetDept === null) {
                        $message = Translator::trans('user.dept_not_found', [], 'system');

                        throw new ValidationException($message, [
                            'dept_id' => [$message],
                        ]);
                    }
                    if ((int) ($lockedTargetDept[DeptTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                        throw new ConflictException(Translator::trans('user.dept_disabled', [], 'system'));
                    }
                    $updateData[UserTable::DEPT_ID] = $requestedDeptId;
                }
                $rbacChanged = true;
            }

            if ($hasRoleIds) {

                if ($sortedRequested !== $currentRoleIds) {
                    if (!$actor->isSuperAdmin() && (int) $actor->userId() === $id) {
                        throw new ForbiddenException(Translator::trans('user.cannot_modify_own_roles', [], 'system'));
                    }

                    // 仅对本次新增赋予的角色校验存在、启用与防提权（按目标用户最终归属部门判定 DEPT_AND_CHILD 覆盖）
                    $addedRoleIds = array_values(array_diff($sortedRequested, $currentRoleIds));
                    if ($addedRoleIds !== []) {
                        $finalUserDeptId = $hasDeptId ? $requestedDeptId : $targetCurrentDeptId;
                        self::assertRolesAssignable($actor, $addedRoleIds, $lockedRoles, $lockedMenus, $finalUserDeptId, $departments);
                    }

                    UserRoleTable::replaceForUser($id, $sortedRequested);
                    $rbacChanged = true;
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

            if ($rbacChanged) {
                RbacMetaTable::bumpVersion();
            }

            // 禁用账号或保持禁用态时递增 session_version，阻断旧令牌在任何缓存异常场景下复活
            if ($targetStatus === UserStatus::DISABLED->value) {
                if ($targetCurrentStatus === UserStatus::ENABLED->value) {
                    UserTable::incrementSessionVersion($id, $nowDb);
                }

                $latestRow = UserTable::find($id, [UserTable::SESSION_VERSION]);
                $minValidVersion = is_array($latestRow)
                    ? (int) ($latestRow[UserTable::SESSION_VERSION] ?? 1)
                    : 1;

                return $minValidVersion;
            }

            return null;
        });

        // 事务已提交，响应前同步清理 Redis；失败直抛 HTTP 503
        if ($minValidVersionAfterDisable !== null) {
            $revokedHashes = $this->resolveSessionStore()->revokeAllForUser($id);
            $this->resolveSseNotifier()->revokeUserSessions(
                $id,
                'account_disabled',
                $minValidVersionAfterDisable,
                $revokedHashes,
                false
            );
        } else {
            $this->resolveSessionStore()->invalidateUserContext($id);
        }

        return $this->detail($id);
    }

    /**
     * 重置目标管理员密码：校验单条数据权限范围与非超管护栏，事务内更新哈希并递增 session_version，随后同步全量吊销在线会话。
     */
    public function resetPassword(AuthContext $actor, int $id, string $newPassword): void
    {
        $nowDb = $this->nowDbString();
        $newHash = password_hash($newPassword, PASSWORD_DEFAULT);

        $roleIds = UserRoleTable::findRoleIdsByUserId($id);
        $newSessionVersion = TransactionManager::run(static function () use ($actor, $id, $newHash, $nowDb, $roleIds): int {
            $departments = !$actor->isSuperAdmin() ? DeptTable::lockAllForShare() : null;
            $lockedMenus = !$actor->isSuperAdmin() ? MenuTable::lockAllForShare() : [];
            $lockedRoles = RoleTable::lockByIdsForShare($roleIds);
            $existing = UserTable::findByIdForUpdate($id);
            if ($existing === null) {
                throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
            }

            $targetIsSuperAdmin = (bool) ((int) ($existing[UserTable::IS_SUPER_ADMIN] ?? 0));
            $targetDeptId = isset($existing[UserTable::DEPT_ID]) ? (int) $existing[UserTable::DEPT_ID] : null;
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);
            DataScopeGuard::assertOwnerOrScope($actor, $id, $targetDeptId);
            $currentRoleIds = self::assertCurrentRolesLocked($id, $lockedRoles);
            self::assertTargetRolesCovered($actor, $id, $currentRoleIds, $lockedRoles, $lockedMenus, $targetDeptId, $departments);

            UserTable::incrementSessionVersion($id, $nowDb, [
                UserTable::PASSWORD_HASH => $newHash,
            ]);

            return ((int) ($existing[UserTable::SESSION_VERSION] ?? 1)) + 1;
        });

        $revokedHashes = $this->resolveSessionStore()->revokeAllForUser($id);
        $this->resolveSseNotifier()->revokeUserSessions(
            $id,
            'password_reset',
            $newSessionVersion,
            $revokedHashes,
            false
        );
    }

    /**
     * 强制下线目标管理员：校验单条数据权限范围与非超管护栏，事务内递增 session_version，随后同步清空全部活跃令牌与权限缓存。
     */
    public function kick(AuthContext $actor, int $id): void
    {
        $nowDb = $this->nowDbString();

        $roleIds = UserRoleTable::findRoleIdsByUserId($id);
        $newSessionVersion = TransactionManager::run(static function () use ($actor, $id, $nowDb, $roleIds): int {
            $departments = !$actor->isSuperAdmin() ? DeptTable::lockAllForShare() : null;
            $lockedMenus = !$actor->isSuperAdmin() ? MenuTable::lockAllForShare() : [];
            $lockedRoles = RoleTable::lockByIdsForShare($roleIds);
            $existing = UserTable::findByIdForUpdate($id);
            if ($existing === null) {
                throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
            }

            $targetIsSuperAdmin = (bool) ((int) ($existing[UserTable::IS_SUPER_ADMIN] ?? 0));
            $targetDeptId = isset($existing[UserTable::DEPT_ID]) ? (int) $existing[UserTable::DEPT_ID] : null;
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);
            DataScopeGuard::assertOwnerOrScope($actor, $id, $targetDeptId);
            $currentRoleIds = self::assertCurrentRolesLocked($id, $lockedRoles);
            self::assertTargetRolesCovered($actor, $id, $currentRoleIds, $lockedRoles, $lockedMenus, $targetDeptId, $departments);

            UserTable::incrementSessionVersion($id, $nowDb);

            return ((int) ($existing[UserTable::SESSION_VERSION] ?? 1)) + 1;
        });

        $revokedHashes = $this->resolveSessionStore()->revokeAllForUser($id);
        $this->resolveSseNotifier()->revokeUserSessions(
            $id,
            'kicked',
            $newSessionVersion,
            $revokedHashes,
            false
        );
    }

    /**
     * 受保护硬删除目标管理员（禁删自己、事务行锁禁删最后一名启用超管、非超管禁删超管、校验数据范围），
     * 删除时同步清理 sys_user_role 并递增 rbac_version，提交后同步清空全部活跃令牌与权限缓存。
     */
    public function delete(AuthContext $actor, int $id): void
    {
        if ((int) $actor->userId() === $id) {
            throw new ConflictException(Translator::trans('user.cannot_delete_self', [], 'system'));
        }

        $roleIds = UserRoleTable::findRoleIdsByUserId($id);
        TransactionManager::run(static function () use ($actor, $id, $roleIds): void {
            $departments = !$actor->isSuperAdmin() ? DeptTable::lockAllForShare() : null;
            $lockedMenus = !$actor->isSuperAdmin() ? MenuTable::lockAllForShare() : [];
            $lockedRoles = RoleTable::lockByIdsForShare($roleIds);
            $probe = UserTable::find($id, [UserTable::ID, UserTable::IS_SUPER_ADMIN]);
            if ($probe === null) {
                throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
            }

            $targetIsSuperAdmin = (bool) ((int) ($probe[UserTable::IS_SUPER_ADMIN] ?? 0));
            self::assertCanOperateTarget($actor, $targetIsSuperAdmin);

            if ($targetIsSuperAdmin) {
                $lockedSupers = UserTable::lockAllSuperAdminsForUpdate();
                if (!isset($lockedSupers[$id])) {
                    throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
                }

                $targetStatus = $lockedSupers[$id]['status'];
                $targetDeptId = $lockedSupers[$id]['dept_id'];
                $enabledSuperCount = self::countEnabledInLockedSupers($lockedSupers);
                if ($targetStatus === UserStatus::ENABLED->value && $enabledSuperCount <= 1) {
                    throw new ConflictException(Translator::trans('user.cannot_delete_last_super_admin', [], 'system'));
                }
            } else {
                $lockedTarget = UserTable::findByIdForUpdate($id);
                if ($lockedTarget === null) {
                    throw new NotFoundException(Translator::trans('user.not_found', [], 'system'));
                }
                $targetDeptId = isset($lockedTarget[UserTable::DEPT_ID]) ? (int) $lockedTarget[UserTable::DEPT_ID] : null;
            }

            DataScopeGuard::assertOwnerOrScope($actor, $id, $targetDeptId);
            $currentRoleIds = self::assertCurrentRolesLocked($id, $lockedRoles);
            self::assertTargetRolesCovered($actor, $id, $currentRoleIds, $lockedRoles, $lockedMenus, $targetDeptId, $departments);

            UserRoleTable::deleteByUserId($id);
            UserTable::deleteById($id);
            RbacMetaTable::bumpVersion();
        });

        $revokedHashes = $this->resolveSessionStore()->revokeAllForUser($id);
        $this->resolveSseNotifier()->revokeUserSessions(
            $id,
            'account_deleted',
            null,
            $revokedHashes,
            true
        );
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

    /**
     * 校验待赋予角色集合存在（422）、均为启用态（409），且非超管操作者权限覆盖所授角色（防提权 403）。
     *
     * @param list<int> $roleIds
     * @param array<int, array<string, mixed>> $lockedRoles
     * @param array<int, array<string, mixed>> $lockedMenus
     * @param array<int, array<string, mixed>>|null $departments
     */
    private static function assertRolesAssignable(
        ?AuthContext $actor,
        array $roleIds,
        array $lockedRoles,
        array $lockedMenus,
        ?int $targetUserDeptId,
        ?array $departments,
    ): void {
        foreach ($roleIds as $rid) {
            if (!isset($lockedRoles[$rid])) {
                $message = Translator::trans('user.roles_not_found', [], 'system');

                throw new ValidationException($message, [
                    'role_ids' => [$message],
                ]);
            }
            if ((int) ($lockedRoles[$rid][RoleTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                throw new ConflictException(Translator::trans('user.role_disabled', [], 'system'));
            }

            if ($actor !== null && !$actor->isSuperAdmin()) {
                $roleDataScope = (int) ($lockedRoles[$rid][RoleTable::DATA_SCOPE] ?? DataScopeType::SELF->value);
                $roleMenuIds = RoleMenuTable::findMenuIdsByRoleId($rid);
                $roleDeptIds = $roleDataScope === DataScopeType::CUSTOM->value
                    ? RoleDeptTable::findDeptIdsByRoleId($rid)
                    : [];
                $rolePerms = RbacResolver::extractDeclaredPermissions($roleMenuIds, $lockedMenus);
                RbacResolver::assertActorCoversRoleGrant(
                    $actor,
                    $rolePerms,
                    $roleDataScope,
                    $roleDeptIds,
                    $targetUserDeptId,
                    true,
                    $departments
                );
            }
        }
    }

    /**
     * 用户锁内重读关联，发现锁前探测遗漏时拒绝，不能在用户锁后补取角色锁。
     *
     * @param array<int, array<string, mixed>> $lockedRoles
     * @return list<int>
     */
    private static function assertCurrentRolesLocked(int $id, array $lockedRoles): array
    {
        $current = UserRoleTable::findRoleIdsByUserId($id, true);
        foreach ($current as $rid) {
            if (!isset($lockedRoles[$rid])) {
                throw new ConflictException(Translator::trans('user.roles_changed_concurrently', [], 'system'));
            }
        }

        return $current;
    }

    /**
     * 敏感操作保护目标启用角色的真实授权；换部门时本人也必须检查最终范围。
     *
     * @param list<int> $roleIds
     * @param array<int, array<string, mixed>> $lockedRoles
     * @param array<int, array<string, mixed>> $lockedMenus
     * @param array<int, array<string, mixed>>|null $departments
     */
    private static function assertTargetRolesCovered(
        AuthContext $actor,
        int $id,
        array $roleIds,
        array $lockedRoles,
        array $lockedMenus,
        ?int $deptId,
        ?array $departments,
        bool $allowSelf = true,
    ): void {
        if ($actor->isSuperAdmin() || ($allowSelf && (int) $actor->userId() === $id)) {
            return;
        }
        foreach ($roleIds as $rid) {
            $role = $lockedRoles[$rid] ?? null;
            if ($role === null) {
                $message = Translator::trans('user.role_not_found', [], 'system');

                throw new ValidationException($message, ['role_ids' => [$message]]);
            }
            if ((int) $role[RoleTable::STATUS] !== UserStatus::ENABLED->value) {
                continue;
            }
            $scope = (int) $role[RoleTable::DATA_SCOPE];
            $permissions = RbacResolver::extractDeclaredPermissions(RoleMenuTable::findMenuIdsByRoleId($rid), $lockedMenus);
            $deptIds = $scope === DataScopeType::CUSTOM->value ? RoleDeptTable::findDeptIdsByRoleId($rid) : [];
            RbacResolver::assertActorCoversRoleGrant($actor, $permissions, $scope, $deptIds, $deptId, true, $departments);
        }
    }

    private static function assertCanOperateTarget(AuthContext $actor, bool $targetIsSuperAdmin): void
    {
        if ($targetIsSuperAdmin && !$actor->isSuperAdmin()) {
            throw new ForbiddenException(Translator::trans('user.only_super_admin_modify_super_admin', [], 'system'));
        }
    }

    /**
     * @param NormalizedUserRow $normalized
     * @param array<int, string> $deptNames
     * @param list<RoleSummaryRow> $roles
     * @return EnrichedUserRow
     */
    private static function attachRelations(array $normalized, array $deptNames, array $roles): array
    {
        $deptId = $normalized['dept_id'];
        $roleIds = [];
        foreach ($roles as $role) {
            $roleIds[] = $role['id'];
        }

        return [
            'id' => $normalized['id'],
            'username' => $normalized['username'],
            'nickname' => $normalized['nickname'],
            'email' => $normalized['email'],
            'phone' => $normalized['phone'],
            'dept_id' => $deptId,
            'dept_name' => $deptId !== null ? ($deptNames[$deptId] ?? null) : null,
            'role_ids' => $roleIds,
            'roles' => $roles,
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

    private function resolveRoleService(): RoleService
    {
        if ($this->roleService !== null) {
            return $this->roleService;
        }

        $resolved = Container::get(RoleService::class);

        return $resolved instanceof RoleService ? $resolved : new RoleService();
    }

    private function resolveSseNotifier(): SseNotifier
    {
        if ($this->sseNotifier !== null) {
            return $this->sseNotifier;
        }

        $resolved = Container::get(SseNotifier::class);

        return $resolved instanceof SseNotifier ? $resolved : new SseNotifier();
    }

    private function nowDbString(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)))
            ->format('Y-m-d H:i:s');
    }
}
