<?php

declare(strict_types=1);

namespace app\common\auth;

use app\common\exception\ForbiddenException;

/**
 * 单条资源数据范围守卫，校验当前身份对目标资源的归属或部门数据权限。
 */
final class DataScopeGuard
{
    /**
     * 校验通过顺序：超级管理员 -> 资源所有者 -> 全部数据范围 -> 授权部门列表，均不满足则抛 403。
     */
    public static function assertOwnerOrScope(
        AuthContext $auth,
        int|string $resourceOwnerId,
        ?int $resourceDeptId = null,
    ): void {
        if ($auth->isSuperAdmin()) {
            return;
        }

        if ((string) $auth->userId() === (string) $resourceOwnerId) {
            return;
        }

        $scope = $auth->dataScope();
        if (($scope['all'] ?? false) === true) {
            return;
        }

        if ($resourceDeptId !== null && isset($scope['dept_ids']) && is_array($scope['dept_ids'])) {
            foreach ($scope['dept_ids'] as $allowedDeptId) {
                if ((int) $allowedDeptId === $resourceDeptId) {
                    return;
                }
            }
        }

        throw new ForbiddenException('Insufficient data scope permission');
    }
}
