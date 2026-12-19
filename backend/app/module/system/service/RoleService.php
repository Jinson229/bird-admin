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
use app\common\i18n\Translator;
use app\common\module\ModuleRegistry;
use app\module\system\enum\DataScopeType;
use app\module\system\table\DeptTable;
use app\module\system\table\MenuTable;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\RoleDeptTable;
use app\module\system\table\RoleMenuTable;
use app\module\system\table\RoleTable;
use app\module\system\table\UserRoleTable;
use app\module\system\table\UserTable;
use app\module\system\validator\RoleValidator;
use Illuminate\Database\QueryException;

/**
 * 角色全生命周期与授权管理服务（无状态）：
 * - 提供标准分页筛选查询与仅需认证的启用角色下拉选项；
 * - 全程遵守全局锁顺序 sys_dept -> sys_menu -> sys_role -> sys_user -> sys_rbac_meta；
 * - 强制非超管防权限提升与高权角色保护（403）、已分配角色禁删（409）及事务内递增全局 rbac_version。
 *
 * @phpstan-import-type NormalizedRoleRow from RoleTable
 * @phpstan-import-type RoleSummaryRow from RoleTable
 * @phpstan-type RoleDetailRow array{
 *     id: int,
 *     code: string,
 *     name: string,
 *     data_scope: int,
 *     sort: int,
 *     status: int,
 *     remark: string,
 *     menu_ids: list<int>,
 *     dept_ids: list<int>,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 */
final class RoleService
{
    /**
     * 标准分页查询角色列表（支持 code/name 转义模糊匹配、status/data_scope 精确筛选与白名单稳定排序）。
     *
     * @param array{
     *     page: int,
     *     page_size: int,
     *     code: string|null,
     *     name: string|null,
     *     status: int|null,
     *     data_scope: int|null,
     *     sort_by: string|null,
     *     sort_dir: 'asc'|'desc'
     * } $filters
     * @return array{items: list<NormalizedRoleRow>, total: int, page: int, page_size: int}
     */
    public function list(array $filters): array
    {
        $query = RoleTable::query();

        if ($filters['code'] !== null) {
            $escaped = RoleTable::escapeLike($filters['code']);
            $query->where(RoleTable::CODE, 'like', '%' . $escaped . '%');
        }
        if ($filters['name'] !== null) {
            $escaped = RoleTable::escapeLike($filters['name']);
            $query->where(RoleTable::NAME, 'like', '%' . $escaped . '%');
        }
        if ($filters['status'] !== null) {
            $query->where(RoleTable::STATUS, $filters['status']);
        }
        if ($filters['data_scope'] !== null) {
            $query->where(RoleTable::DATA_SCOPE, $filters['data_scope']);
        }

        RoleTable::applySort($query, $filters['sort_by'] ?? RoleTable::SORT, $filters['sort_dir']);
        $paged = RoleTable::paginate($query, $filters['page'], $filters['page_size']);

        $items = [];
        foreach ($paged['items'] as $row) {
            $items[] = RoleTable::normalizeRow($row);
        }

        return [
            'items' => $items,
            'total' => $paged['total'],
            'page' => $paged['page'],
            'page_size' => $paged['page_size'],
        ];
    }

    /**
     * 返回启用态最小角色列表（供用户分配角色下拉消费，不依赖 system:role:list）。
     *
     * @return list<array{id: int, code: string, name: string, data_scope: int}>
     */
    public function listEnabledOptions(): array
    {
        return RoleTable::listEnabledOptions();
    }

    /**
     * 角色授权最小菜单树：角色写权限即可读取，越权节点只作不可勾选的必要祖先。
     *
     * @return list<array<string, mixed>>
     */
    public function listGrantOptions(AuthContext $actor): array
    {
        if (!$actor->hasPermission('system:role:create') && !$actor->hasPermission('system:role:update')) {
            throw new ForbiddenException(Translator::trans('role.grant_permission_required', [], 'system'));
        }
        $children = [];
        foreach (MenuTable::listAllOrdered() as $row) {
            $parentId = isset($row[MenuTable::PARENT_ID]) ? (int) $row[MenuTable::PARENT_ID] : 0;
            $children[$parentId][] = $row;
        }

        $registry = ModuleRegistry::instance();
        if (!$registry->isBooted()) {
            $registry->loadFromDirectory(dirname(__DIR__, 2));
        }
        Translator::registerFromRegistry($registry);

        return self::grantOptionBranch($actor, $children, 0, $registry);
    }

    /**
     * @param array<int, list<array<string, mixed>>> $children
     * @return list<array<string, mixed>>
     */
    private static function grantOptionBranch(
        AuthContext $actor,
        array $children,
        int $parentId,
        ModuleRegistry $registry,
    ): array {
        $result = [];
        foreach ($children[$parentId] ?? [] as $row) {
            $id = (int) $row[MenuTable::ID];
            $branch = self::grantOptionBranch($actor, $children, $id, $registry);
            $permission = $row[MenuTable::PERMISSION_CODE] ?? null;
            $selectable = !is_string($permission) || $permission === '' || $actor->hasPermission($permission);
            if (!$selectable && $branch === []) {
                continue;
            }
            $code = (string) ($row[MenuTable::CODE] ?? '');
            $rawTitle = (string) $row[MenuTable::TITLE];
            $result[] = [
                'id' => $id,
                'title' => $rawTitle,
                'display_title' => MenuService::resolveDisplayTitle($code, $rawTitle, null, $registry),
                'permission_code' => $selectable ? $permission : null,
                'route_path' => $row[MenuTable::ROUTE_PATH] ?? null,
                'selectable' => $selectable,
                'children' => $branch,
            ];
        }

        return $result;
    }

    /**
     * 查询单条角色详情（附带已绑定 menu_ids 与 dept_ids）；不存在抛 404。
     *
     * @return RoleDetailRow
     */
    public function detail(int $id): array
    {
        $row = RoleTable::find($id);
        if ($row === null) {
            throw new NotFoundException(Translator::trans('role.not_found', [], 'system'));
        }

        $normalized = RoleTable::normalizeRow($row);

        return [
            'id' => $normalized['id'],
            'code' => $normalized['code'],
            'name' => $normalized['name'],
            'data_scope' => $normalized['data_scope'],
            'sort' => $normalized['sort'],
            'status' => $normalized['status'],
            'remark' => $normalized['remark'],
            'menu_ids' => RoleMenuTable::findMenuIdsByRoleId($id),
            'dept_ids' => $normalized['data_scope'] === DataScopeType::CUSTOM->value
                ? RoleDeptTable::findDeptIdsByRoleId($id)
                : [],
            'created_at' => $normalized['created_at'],
            'updated_at' => $normalized['updated_at'],
        ];
    }

    /**
     * 创建角色并写入菜单/自定义部门授权：遵循 sys_dept -> sys_menu -> sys_role -> sys_rbac_meta 锁序，
     * 校验非超管防提权与引用存在性，提交前原子递增全局 rbac_version。
     *
     * @param array<string, mixed> $rawInput
     * @return RoleDetailRow
     */
    public function create(AuthContext $actor, array $rawInput): array
    {
        $data = RoleValidator::validateCreate($rawInput);

        try {
            /** @var int $createdId */
            $createdId = TransactionManager::run(static function () use ($actor, $data): int {
                $departments = !$actor->isSuperAdmin() ? DeptTable::lockAllForShare() : null;
                // 1. 锁序第 1 环：自定义数据范围时按主键升序对目标部门加 FOR SHARE 锁核验存在性
                if ($data['data_scope'] === DataScopeType::CUSTOM->value) {
                    $lockedDepts = DeptTable::lockByIdsForShare($data['dept_ids']);
                    if (count($lockedDepts) !== count($data['dept_ids'])) {
                        $message = Translator::trans('role.depts_not_found', [], 'system');

                        throw new ValidationException($message, [
                            'dept_ids' => [$message],
                        ]);
                    }
                }

                // 2. 锁序第 2 环：对菜单表加 FOR SHARE 锁核验全部 menu_ids 存在并提取声明权限码
                $lockedMenus = MenuTable::lockAllForShare();
                foreach ($data['menu_ids'] as $mid) {
                    if (!isset($lockedMenus[$mid])) {
                        $message = Translator::trans('role.menus_not_found', [], 'system');

                        throw new ValidationException($message, [
                            'menu_ids' => [$message],
                        ]);
                    }
                }

                $declaredPerms = RbacResolver::extractDeclaredPermissions($data['menu_ids'], $lockedMenus);
                RbacResolver::assertActorCoversRoleGrant($actor, $declaredPerms, $data['data_scope'], $data['dept_ids'], null, false, $departments);

                // 3. 锁序第 3 环：写 sys_role 与关联表
                if (RoleTable::existsByCode($data['code'])) {
                    throw new ConflictException(Translator::trans('role.code_exists', [], 'system'));
                }

                $now = date('Y-m-d H:i:s');
                $roleId = (int) RoleTable::insertGetId([
                    RoleTable::CODE => $data['code'],
                    RoleTable::NAME => $data['name'],
                    RoleTable::DATA_SCOPE => $data['data_scope'],
                    RoleTable::SORT => $data['sort'],
                    RoleTable::STATUS => $data['status'],
                    RoleTable::REMARK => $data['remark'],
                    RoleTable::CREATED_AT => $now,
                    RoleTable::UPDATED_AT => $now,
                ]);

                RoleMenuTable::replaceForRole($roleId, $data['menu_ids']);
                RoleDeptTable::replaceForRole(
                    $roleId,
                    $data['data_scope'] === DataScopeType::CUSTOM->value ? $data['dept_ids'] : []
                );

                // 4. 锁序尾环：递增全局 rbac_version
                RbacMetaTable::bumpVersion();

                return $roleId;
            });
        } catch (QueryException $e) {
            if (BaseTable::isDuplicateKeyException($e)) {
                throw new ConflictException(Translator::trans('role.code_exists', [], 'system'), 40900, $e);
            }

            throw $e;
        }

        return $this->detail($createdId);
    }

    /**
     * 编辑角色及授权：拒绝改写不可变 code、校验操作者覆盖既有高权角色与新授权（防提权 403），
     * 遵守统一锁序并在事务内原子递增全局 rbac_version。
     *
     * @param array<string, mixed> $rawInput
     * @return RoleDetailRow
     */
    public function update(AuthContext $actor, int $id, array $rawInput): array
    {
        // 预先提取待校验部门 ID 列表（仅作锁序前置，完整校验在锁内基于权威 existingCode 执行）
        /** @var array<string, list<string>> $probeErrors */
        $probeErrors = [];
        $candidateDeptIds = array_key_exists('dept_ids', $rawInput)
            ? RoleValidator::parsePositiveIdArray($rawInput['dept_ids'], 'dept_ids', $probeErrors)
            : [];

        TransactionManager::run(static function () use ($actor, $id, $rawInput, $candidateDeptIds): void {
            $departments = !$actor->isSuperAdmin() ? DeptTable::lockAllForShare() : null;
            // 1. 锁序第 1 环：对候选部门集合加 FOR SHARE 锁防并发删除
            $lockedDepts = $candidateDeptIds !== [] ? DeptTable::lockByIdsForShare($candidateDeptIds) : [];

            // 2. 锁序第 2 环：对菜单表加 FOR SHARE 锁防并发删菜单并支撑防提权判定
            $lockedMenus = MenuTable::lockAllForShare();

            // 3. 锁序第 3 环：按主键对目标角色加 FOR UPDATE 排他锁
            $existing = RoleTable::lockByIdForUpdate($id);
            if ($existing === null) {
                throw new NotFoundException(Translator::trans('role.not_found', [], 'system'));
            }

            $existingCode = (string) $existing[RoleTable::CODE];
            $existingDataScope = (int) $existing[RoleTable::DATA_SCOPE];
            $existingMenuIds = RoleMenuTable::findMenuIdsByRoleId($id);
            $existingDeptIds = $existingDataScope === DataScopeType::CUSTOM->value
                ? RoleDeptTable::findDeptIdsByRoleId($id)
                : [];

            $boundUsers = !$actor->isSuperAdmin()
                ? UserTable::lockByIdsForShare(UserRoleTable::findUserIdsByRoleId($id, true))
                : [];

            // 非超管先校验是否覆盖目标角色当前既有授权（禁止编辑/禁用高权角色）
            $existingPerms = RbacResolver::extractDeclaredPermissions($existingMenuIds, $lockedMenus);
            self::assertRoleGrantCovered($actor, $existingPerms, $existingDataScope, $existingDeptIds, $boundUsers, $departments);

            $data = RoleValidator::validateUpdate($rawInput, $existingCode);
            $finalMenuIds = $data['has_menu_ids'] ? $data['menu_ids'] : $existingMenuIds;
            $finalDeptIds = $data['data_scope'] === DataScopeType::CUSTOM->value
                ? ($data['has_dept_ids'] ? $data['dept_ids'] : $existingDeptIds)
                : [];

            if ($data['data_scope'] === DataScopeType::CUSTOM->value) {
                if ($finalDeptIds === []) {
                    $message = Translator::trans('role.custom_scope_requires_depts', [], 'system');

                    throw new ValidationException($message, [
                        'dept_ids' => [$message],
                    ]);
                }
                if ($data['has_dept_ids']) {
                    if (count($lockedDepts) !== count($finalDeptIds)) {
                        $message = Translator::trans('role.depts_not_found', [], 'system');

                        throw new ValidationException($message, [
                            'dept_ids' => [$message],
                        ]);
                    }
                }
            }

            foreach ($finalMenuIds as $mid) {
                if (!isset($lockedMenus[$mid])) {
                    $message = Translator::trans('role.menus_not_found', [], 'system');

                    throw new ValidationException($message, [
                        'menu_ids' => [$message],
                    ]);
                }
            }

            // 校验非超管是否覆盖新提交的完整授权集合
            $finalPerms = RbacResolver::extractDeclaredPermissions($finalMenuIds, $lockedMenus);
            self::assertRoleGrantCovered($actor, $finalPerms, $data['data_scope'], $finalDeptIds, $boundUsers, $departments);

            RoleTable::updateById($id, [
                RoleTable::NAME => $data['name'],
                RoleTable::DATA_SCOPE => $data['data_scope'],
                RoleTable::SORT => $data['sort'],
                RoleTable::STATUS => $data['status'],
                RoleTable::REMARK => $data['remark'],
                RoleTable::UPDATED_AT => date('Y-m-d H:i:s'),
            ]);

            if ($data['has_menu_ids']) {
                RoleMenuTable::replaceForRole($id, $finalMenuIds);
            }
            if ($data['data_scope'] !== DataScopeType::CUSTOM->value || $data['has_dept_ids']) {
                RoleDeptTable::replaceForRole($id, $finalDeptIds);
            }

            RbacMetaTable::bumpVersion();
        });

        return $this->detail($id);
    }

    /**
     * 受保护硬删除角色：遵循 sys_menu -> sys_role (FOR UPDATE) -> sys_user_role (FOR SHARE) -> sys_rbac_meta 锁序，
     * 禁止非超管删高权角色（403），存在管理员绑定时拒绝删除（409），通过则同步清理角色菜单与自定义部门关联。
     */
    public function delete(AuthContext $actor, int $id): void
    {
        TransactionManager::run(static function () use ($actor, $id): void {
            $departments = !$actor->isSuperAdmin() ? DeptTable::lockAllForShare() : null;
            $lockedMenus = !$actor->isSuperAdmin() ? MenuTable::lockAllForShare() : [];

            $existing = RoleTable::lockByIdForUpdate($id);
            if ($existing === null) {
                throw new NotFoundException(Translator::trans('role.not_found', [], 'system'));
            }

            if (!$actor->isSuperAdmin()) {
                $existingDataScope = (int) $existing[RoleTable::DATA_SCOPE];
                $existingMenuIds = RoleMenuTable::findMenuIdsByRoleId($id);
                $existingDeptIds = $existingDataScope === DataScopeType::CUSTOM->value
                    ? RoleDeptTable::findDeptIdsByRoleId($id)
                    : [];
                $existingPerms = RbacResolver::extractDeclaredPermissions($existingMenuIds, $lockedMenus);
                RbacResolver::assertActorCoversRoleGrant($actor, $existingPerms, $existingDataScope, $existingDeptIds, null, false, $departments);
            }

            if (UserRoleTable::existsByRoleIdForShare($id)) {
                throw new ConflictException(Translator::trans('role.cannot_delete_assigned', [], 'system'));
            }

            RoleMenuTable::deleteByRoleId($id);
            RoleDeptTable::deleteByRoleId($id);
            RoleTable::deleteById($id);
            RbacMetaTable::bumpVersion();
        });
    }

    /**
     * 共享角色必须按全部受影响用户实际归属检查，未绑定角色沿用保守的模板授权检查。
     *
     * @param list<string> $permissions
     * @param list<int> $deptIds
     * @param array<int, array<string, mixed>> $boundUsers
     * @param array<int, array<string, mixed>>|null $departments
     */
    private static function assertRoleGrantCovered(
        AuthContext $actor,
        array $permissions,
        int $scope,
        array $deptIds,
        array $boundUsers,
        ?array $departments,
    ): void {
        if ($boundUsers === []) {
            RbacResolver::assertActorCoversRoleGrant($actor, $permissions, $scope, $deptIds, null, false, $departments);
        }
        foreach ($boundUsers as $user) {
            $deptId = isset($user[UserTable::DEPT_ID]) ? (int) $user[UserTable::DEPT_ID] : null;
            RbacResolver::assertActorCoversRoleGrant($actor, $permissions, $scope, $deptIds, $deptId, true, $departments);
        }
    }

    /**
     * 批量按角色 ID 查询脱敏角色摘要（单次 SQL 防 N+1）。
     *
     * @param list<int> $ids
     * @return array<int, RoleSummaryRow>
     */
    public function findSummariesByIds(array $ids): array
    {
        return RoleTable::findSummariesByIds($ids);
    }

    /**
     * 按管理员 ID 集合批量查询每个用户绑定的角色摘要列表（最多 2 次固定查询防 N+1）。
     *
     * @param list<int> $userIds
     * @return array<int, list<RoleSummaryRow>>
     */
    public function findRoleSummariesByUserIds(array $userIds): array
    {
        $roleIdsByUser = UserRoleTable::findRoleIdsByUserIds($userIds);
        if ($roleIdsByUser === []) {
            return [];
        }

        $allRoleIds = [];
        foreach ($roleIdsByUser as $rids) {
            foreach ($rids as $rid) {
                $allRoleIds[$rid] = $rid;
            }
        }

        $summariesById = RoleTable::findSummariesByIds(array_values($allRoleIds));
        $result = [];
        foreach ($roleIdsByUser as $uid => $rids) {
            $userRoles = [];
            foreach ($rids as $rid) {
                if (isset($summariesById[$rid])) {
                    $userRoles[] = $summariesById[$rid];
                }
            }
            $result[$uid] = $userRoles;
        }

        return $result;
    }
}
