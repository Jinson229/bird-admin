<?php

declare(strict_types=1);

namespace app\common\auth;

use app\common\exception\ForbiddenException;

final class DataScopeGuard
{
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
