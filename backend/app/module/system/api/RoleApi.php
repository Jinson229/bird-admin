<?php

declare(strict_types=1);

namespace app\module\system\api;

use app\module\system\service\RoleService;
use app\module\system\table\RoleTable;
use support\Container;

/**
 * system 模块对外暴露的角色显式薄门面。
 * 供声明了 requires => ['system'] 的其他模块按显式具名方法批量查询角色与用户角色映射，防 N+1 且零魔术代理。
 *
 * @phpstan-import-type RoleSummaryRow from RoleTable
 */
final class RoleApi
{
    private ?RoleService $roleService;

    public function __construct(?RoleService $roleService = null)
    {
        $this->roleService = $roleService;
    }

    /**
     * 按角色 ID 集合单次 SQL 批量查询脱敏角色摘要映射（自动去重，空数组短路不查库）。
     *
     * @param list<int> $ids
     * @return array<int, RoleSummaryRow>
     */
    public function findByIds(array $ids): array
    {
        return $this->resolveRoleService()->findSummariesByIds($ids);
    }

    /**
     * 按管理员 ID 集合批量查询每名用户已绑定的角色摘要列表（空数组短路不查库）。
     *
     * @param list<int> $userIds
     * @return array<int, list<RoleSummaryRow>>
     */
    public function findRoleSummariesByUserIds(array $userIds): array
    {
        return $this->resolveRoleService()->findRoleSummariesByUserIds($userIds);
    }

    private function resolveRoleService(): RoleService
    {
        if ($this->roleService !== null) {
            return $this->roleService;
        }

        $resolved = Container::get(RoleService::class);

        return $resolved instanceof RoleService ? $resolved : new RoleService();
    }
}
