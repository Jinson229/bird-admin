<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\AuthContext;
use app\common\auth\DataScopeGuard;
use app\common\exception\AuthException;
use app\common\exception\ForbiddenException;
use app\common\exception\ServiceUnavailableException;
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
use Throwable;

/**
 * RBAC 功能权限与 5 档数据范围统一解析与防权限提升校验服务（无状态）。
 * - 负责按启用角色、启用祖先链菜单与 5 档多角色并集计算用户真实权限上下文；
 * - 提供非超管角色管理与用户分配角色共用的权限子集防提权护栏。
 *
 * @phpstan-type StableUserContext array{status: int, is_super_admin: bool, session_version: int, rbac_version: int, dept_id: int|null, permissions: list<string>, data_scope: NormalizedDataScope}
 * @phpstan-type NormalizedDataScope array{
 *     all: bool,
 *     self_only: bool,
 *     dept_ids: list<int>
 * }
 */
final class RbacResolver
{
    /**
     * 用户、权限、范围及调用方载荷在同一版本围栏内读取，最多三次重试。
     * 缓存只在后置围栏通过后写入；持续变动时拒绝返回混合授权。
     *
     * @template TResult
     * @param callable(array<string, mixed>, StableUserContext): TResult $build
     * @return TResult
     */
    public function withStableUserContext(
        int $userId,
        callable $build,
        ?RedisSessionStore $store = null,
        ?int $expectedSessionVersion = null,
    ): mixed {
        for ($attempt = 0; $attempt < 3; $attempt++) {
            $version = RbacMetaTable::currentVersion();
            $row = UserTable::find($userId, [...UserTable::DEFAULT_COLUMNS, UserTable::SESSION_VERSION]);
            if ($row === null) {
                throw new AuthException('Account does not exist');
            }
            $state = self::userAuthorizationState($row);
            if ($state['status'] !== UserStatus::ENABLED->value
                || ($expectedSessionVersion !== null && $state['session_version'] !== $expectedSessionVersion)) {
                throw new AuthException('Session has been revoked');
            }
            $cached = $store?->getUserContext($userId);
            $cacheMatches = $cached !== null && ($cached['rbac_version'] ?? 0) === $version
                && self::cachedAuthorizationState($cached) === $state;
            $rbac = $cacheMatches ? [
                'permissions' => $cached['permissions'],
                'data_scope' => self::normalizeDataScope($cached['data_scope'], $state['is_super_admin']),
            ] : $this->resolveForUser($userId, $state['is_super_admin'], $state['dept_id']);
            $context = [...$state, 'rbac_version' => $version, ...$rbac];
            $result = $build($row, $context);
            $after = UserTable::findForAuthContext($userId);
            $afterVersion = RbacMetaTable::currentVersion();
            if ($after === null || self::userAuthorizationState($after) !== $state || $afterVersion !== $version) {
                continue;
            }
            if (!$cacheMatches && $store !== null) {
                try {
                    $store->putUserContext($userId, $context);
                } catch (Throwable) {
                    // 当前稳定结果可用，缓存回写失败由下一请求重新回源。
                }
            }

            return $result;
        }

        throw new ServiceUnavailableException('Authorization changed concurrently; retry the request');
    }

    /**
     * @param array<string, mixed> $row
     * @return array{status: int, is_super_admin: bool, session_version: int, dept_id: int|null}
     */
    private static function userAuthorizationState(array $row): array
    {
        return [
            'status' => (int) ($row[UserTable::STATUS] ?? 0),
            'is_super_admin' => (bool) ((int) ($row[UserTable::IS_SUPER_ADMIN] ?? 0)),
            'session_version' => (int) ($row[UserTable::SESSION_VERSION] ?? 1),
            'dept_id' => isset($row[UserTable::DEPT_ID]) ? (int) $row[UserTable::DEPT_ID] : null,
        ];
    }

    /**
     * @param array{status: int, is_super_admin: bool, session_version: int, dept_id: int|null, permissions: list<string>, data_scope: array<string, mixed>, rbac_version?: int} $cached
     * @return array{status: int, is_super_admin: bool, session_version: int, dept_id: int|null}
     */
    private static function cachedAuthorizationState(array $cached): array
    {
        return [
            'status' => $cached['status'],
            'is_super_admin' => $cached['is_super_admin'],
            'session_version' => $cached['session_version'],
            'dept_id' => $cached['dept_id'],
        ];
    }

    /**
     * 解析指定管理员在当前数据库权威状态下的真实功能权限集合与 5 档数据权限并集。
     *
     * @return array{permissions: list<string>, data_scope: NormalizedDataScope}
     */
    public function resolveForUser(int $userId, bool $isSuperAdmin, ?int $deptId): array
    {
        if ($isSuperAdmin) {
            return [
                'permissions' => [],
                'data_scope' => [
                    'all' => true,
                    'self_only' => false,
                    'dept_ids' => [],
                ],
            ];
        }

        $roleIds = UserRoleTable::findRoleIdsByUserId($userId);
        if ($roleIds === []) {
            return [
                'permissions' => [],
                'data_scope' => [
                    'all' => false,
                    'self_only' => true,
                    'dept_ids' => [],
                ],
            ];
        }

        $roleSummaries = RoleTable::findSummariesByIds($roleIds);
        $enabledRoleIds = [];
        $hasAllScope = false;
        $hasDeptAndChild = false;
        $hasDeptOnly = false;
        $customRoleIds = [];

        foreach ($roleSummaries as $roleId => $summary) {
            if ($summary['status'] !== UserStatus::ENABLED->value) {
                continue;
            }
            $enabledRoleIds[] = $roleId;

            $scope = $summary['data_scope'];
            if ($scope === DataScopeType::ALL->value) {
                $hasAllScope = true;
            } elseif ($scope === DataScopeType::DEPT_AND_CHILD->value) {
                $hasDeptAndChild = true;
            } elseif ($scope === DataScopeType::DEPT_ONLY->value) {
                $hasDeptOnly = true;
            } elseif ($scope === DataScopeType::CUSTOM->value) {
                $customRoleIds[] = $roleId;
            }
        }

        if ($enabledRoleIds === []) {
            return [
                'permissions' => [],
                'data_scope' => [
                    'all' => false,
                    'self_only' => true,
                    'dept_ids' => [],
                ],
            ];
        }

        // 1. 功能权限：仅对启用角色绑定的菜单中“自身启用且全部祖先链均启用”的节点提取 permission_code
        $grantedMenuIds = RoleMenuTable::findMenuIdsByRoleIds($enabledRoleIds);
        $permissions = [];
        if ($grantedMenuIds !== []) {
            $allMenuRows = MenuTable::listAllOrdered();
            /** @var array<int, array<string, mixed>> $menusById */
            $menusById = [];
            foreach ($allMenuRows as $row) {
                $menusById[(int) $row[MenuTable::ID]] = $row;
            }
            $permissions = self::extractEffectivePermissions($grantedMenuIds, $menusById);
        }

        // 2. 5 档数据权限并集（Union）
        if ($hasAllScope) {
            $dataScope = [
                'all' => true,
                'self_only' => false,
                'dept_ids' => [],
            ];
        } else {
            $allowedDeptMap = [];
            if ($hasDeptAndChild && $deptId !== null) {
                foreach (DeptTable::findDescendantIds($deptId) as $descId) {
                    $allowedDeptMap[$descId] = $descId;
                }
            }
            if ($hasDeptOnly && $deptId !== null) {
                $allowedDeptMap[$deptId] = $deptId;
            }
            if ($customRoleIds !== []) {
                foreach (RoleDeptTable::findDeptIdsByRoleIds($customRoleIds) as $customDeptId) {
                    $allowedDeptMap[$customDeptId] = $customDeptId;
                }
            }

            $deptIds = array_values($allowedDeptMap);
            sort($deptIds);
            $dataScope = [
                'all' => false,
                'self_only' => $deptIds === [],
                'dept_ids' => $deptIds,
            ];
        }

        return [
            'permissions' => $permissions,
            'data_scope' => $dataScope,
        ];
    }

    /**
     * 从授权菜单 ID 集合中提取实际生效的权限码：
     * 节点自身 status === 1 且其沿 parent_id 到根的全部祖先均 status === 1 时，其非空 permission_code 才生效
     * （visible = 0 仅影响侧边栏隐藏，不剥夺接口授权）。
     *
     * @param list<int> $grantedMenuIds
     * @param array<int, array<string, mixed>> $menusById
     * @return list<string>
     */
    public static function extractEffectivePermissions(array $grantedMenuIds, array $menusById): array
    {
        $perms = [];
        foreach ($grantedMenuIds as $menuId) {
            if (!isset($menusById[$menuId])) {
                continue;
            }
            if (!self::isMenuAncestorChainEnabled($menuId, $menusById)) {
                continue;
            }
            $perm = $menusById[$menuId][MenuTable::PERMISSION_CODE] ?? null;
            if (is_string($perm) && trim($perm) !== '') {
                $trimmed = trim($perm);
                $perms[$trimmed] = $trimmed;
            }
        }

        $result = array_values($perms);
        sort($result);

        return $result;
    }

    /**
     * 从菜单 ID 集合提取全部非空 permission_code（不区分启停态，用于非超管角色授权防提权保守判定）。
     *
     * @param list<int> $menuIds
     * @param array<int, array<string, mixed>> $menusById
     * @return list<string>
     */
    public static function extractDeclaredPermissions(array $menuIds, array $menusById): array
    {
        $perms = [];
        foreach ($menuIds as $menuId) {
            if (!isset($menusById[$menuId])) {
                continue;
            }
            $perm = $menusById[$menuId][MenuTable::PERMISSION_CODE] ?? null;
            if (is_string($perm) && trim($perm) !== '') {
                $trimmed = trim($perm);
                $perms[$trimmed] = $trimmed;
            }
        }

        $result = array_values($perms);
        sort($result);

        return $result;
    }

    /**
     * 非超管防权限提升统一判定：校验操作者自身权限集合与数据范围是否完全覆盖目标角色授权。
     * - 角色管理路径（$targetUserDeptId === null）：授予 DEPT_AND_CHILD 时校验操作者所有授权部门的子树均已闭合在自身 dept_ids 内，
     *   防止仅持有 DEPT_ONLY 的管理员通过新建/编辑 DEPT_AND_CHILD 角色突破子部门数据边界；
     * - 用户分配路径（传入目标用户最终归属 $targetUserDeptId）：按该目标部门实际展开的部门集合校验完全落入操作者 dept_ids 内。
     *
     * @param list<string> $rolePermissionCodes
     * @param list<int> $roleDeptIds
     * @param array<int, array<string, mixed>>|null $lockedDepartments
     */
    public static function assertActorCoversRoleGrant(
        AuthContext $actor,
        array $rolePermissionCodes,
        int $roleDataScope,
        array $roleDeptIds,
        ?int $targetUserDeptId = null,
        bool $targetUserKnown = false,
        ?array $lockedDepartments = null,
    ): void {
        if ($actor->isSuperAdmin()) {
            return;
        }

        foreach ($rolePermissionCodes as $perm) {
            if (!$actor->hasPermission($perm)) {
                throw new ForbiddenException(sprintf(
                    'Privilege escalation denied: you do not hold permission "%s".',
                    $perm
                ));
            }
        }

        if (DataScopeGuard::isAllScope($actor)) {
            return;
        }

        if ($roleDataScope === DataScopeType::ALL->value) {
            throw new ForbiddenException('Privilege escalation denied: cannot grant ALL data scope without holding ALL scope.');
        }

        $actorDeptIds = DataScopeGuard::allowedDeptIds($actor);
        if ($roleDataScope === DataScopeType::CUSTOM->value) {
            foreach ($roleDeptIds as $deptId) {
                if (!in_array($deptId, $actorDeptIds, true)) {
                    throw new ForbiddenException('Privilege escalation denied: custom department scope exceeds your authorized departments.');
                }
            }

            return;
        }

        // 已知无归属用户的部门相对角色贡献空集，不用操作者部门替代。
        if ($targetUserKnown && $targetUserDeptId === null
            && in_array($roleDataScope, [DataScopeType::DEPT_ONLY->value, DataScopeType::DEPT_AND_CHILD->value], true)) {
            return;
        }

        if ($roleDataScope === DataScopeType::DEPT_ONLY->value) {
            if ($actorDeptIds === []) {
                throw new ForbiddenException('Privilege escalation denied: cannot grant department-level data scope with SELF-only scope.');
            }
            if ($targetUserDeptId !== null && !in_array($targetUserDeptId, $actorDeptIds, true)) {
                throw new ForbiddenException('Privilege escalation denied: target user department exceeds your authorized departments.');
            }

            return;
        }

        if ($roleDataScope === DataScopeType::DEPT_AND_CHILD->value) {
            if ($actorDeptIds === []) {
                throw new ForbiddenException('Privilege escalation denied: cannot grant department-level data scope with SELF-only scope.');
            }

            // 目标用户已知部门时，展开其完整子树校验全部落入操作者授权部门集
            if ($targetUserDeptId !== null) {
                foreach (self::grantDescendantIds($targetUserDeptId, $lockedDepartments) as $descId) {
                    if (!in_array($descId, $actorDeptIds, true)) {
                        throw new ForbiddenException('Privilege escalation denied: DEPT_AND_CHILD scope on target user exceeds your authorized sub-departments.');
                    }
                }

                return;
            }

            // 角色管理路径：操作者自身授权部门集必须对全部子孙闭合，防止 DEPT_ONLY 操作者制造 DEPT_AND_CHILD 角色提权
            foreach ($actorDeptIds as $actorDeptId) {
                foreach (self::grantDescendantIds($actorDeptId, $lockedDepartments) as $descId) {
                    if (!in_array($descId, $actorDeptIds, true)) {
                        throw new ForbiddenException('Privilege escalation denied: cannot grant DEPT_AND_CHILD scope without covering all sub-departments.');
                    }
                }
            }
        }
    }

    /**
     * 在已锁部门树中展开授权，避免事务快照读混入锁前旧拓扑。
     *
     * @param array<int, array<string, mixed>>|null $departments
     * @return list<int>
     */
    private static function grantDescendantIds(int $deptId, ?array $departments): array
    {
        if ($departments === null) {
            return DeptTable::findDescendantIds($deptId);
        }
        if (!isset($departments[$deptId])) {
            return [];
        }
        $prefix = (string) $departments[$deptId][DeptTable::ANCESTORS] . $deptId . '/';
        $ids = [$deptId];
        foreach ($departments as $id => $row) {
            if (str_starts_with((string) $row[DeptTable::ANCESTORS], $prefix)) {
                $ids[] = $id;
            }
        }
        sort($ids);

        return $ids;
    }

    /**
     * 规范化数据范围数组结构，确保 /login 与 /me 输出稳定契约 `{ all, self_only, dept_ids }`。
     *
     * @param array<string, mixed> $raw
     * @return NormalizedDataScope
     */
    public static function normalizeDataScope(array $raw, bool $isSuperAdmin): array
    {
        if ($isSuperAdmin || ($raw['all'] ?? false) === true) {
            return [
                'all' => true,
                'self_only' => false,
                'dept_ids' => [],
            ];
        }

        $deptIds = [];
        if (isset($raw['dept_ids']) && is_array($raw['dept_ids'])) {
            foreach ($raw['dept_ids'] as $id) {
                if (is_int($id) && $id > 0) {
                    $deptIds[$id] = $id;
                }
            }
        }
        $list = array_values($deptIds);
        sort($list);

        return [
            'all' => false,
            'self_only' => $list === [],
            'dept_ids' => $list,
        ];
    }

    /**
     * @param array<int, array<string, mixed>> $menusById
     */
    private static function isMenuAncestorChainEnabled(int $menuId, array $menusById): bool
    {
        $cursor = $menuId;
        $visited = [];
        while (isset($menusById[$cursor])) {
            if (isset($visited[$cursor])) {
                return false;
            }
            $visited[$cursor] = true;
            $row = $menusById[$cursor];
            if ((int) ($row[MenuTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                return false;
            }
            $parentId = isset($row[MenuTable::PARENT_ID]) ? (int) $row[MenuTable::PARENT_ID] : null;
            if ($parentId === null) {
                return true;
            }
            $cursor = $parentId;
        }

        return false;
    }
}
