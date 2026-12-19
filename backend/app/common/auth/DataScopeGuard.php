<?php

declare(strict_types=1);

namespace app\common\auth;

use app\common\exception\ForbiddenException;
use app\common\i18n\Translator;
use Illuminate\Database\Query\Builder;

/**
 * 5 档数据范围守卫（列表过滤、单条归属/部门校验、写操作目标部门校验）。
 * 统一消费 AuthContext::dataScope()（`all` / `self_only` / `dept_ids`）并在所有业务查询与写入路径上强制执行。
 */
final class DataScopeGuard
{
    /**
     * 判断当前身份是否拥有全部数据权限（超级管理员或具备 ALL 数据范围）。
     */
    public static function isAllScope(AuthContext $auth): bool
    {
        if ($auth->isSuperAdmin()) {
            return true;
        }

        $scope = $auth->dataScope();

        return ($scope['all'] ?? false) === true;
    }

    /**
     * 提取规范化且去重的授权部门整型 ID 集合。
     *
     * @return list<int>
     */
    public static function allowedDeptIds(AuthContext $auth): array
    {
        $scope = $auth->dataScope();
        $rawIds = $scope['dept_ids'] ?? [];
        if (!is_array($rawIds)) {
            return [];
        }

        $unique = [];
        foreach ($rawIds as $deptId) {
            if (is_int($deptId) && $deptId > 0) {
                $unique[$deptId] = $deptId;
            } elseif (is_string($deptId) && preg_match('/^[1-9]\d*$/', trim($deptId)) === 1) {
                $parsed = (int) trim($deptId);
                $unique[$parsed] = $parsed;
            }
        }

        $result = array_values($unique);
        sort($result);

        return $result;
    }

    /**
     * 为列表 Query Builder 注入显式数据权限过滤条件：
     * - 超级管理员或 ALL 数据范围：不附加过滤；
     * - 拥有授权部门列表：附加显式分组 `($deptColumn IN (...) OR $ownerColumn = $userId)`；
     * - 仅本人（SELF）：限定 `$ownerColumn = $userId`。
     */
    public static function applyToQuery(
        Builder $query,
        AuthContext $auth,
        string $deptColumn = 'dept_id',
        string $ownerColumn = 'id',
    ): void {
        if (self::isAllScope($auth)) {
            return;
        }

        $userId = $auth->userId();
        $deptIds = self::allowedDeptIds($auth);
        if ($deptIds === []) {
            $query->where($ownerColumn, $userId);

            return;
        }

        $query->where(static function (Builder $sub) use ($deptColumn, $deptIds, $ownerColumn, $userId): void {
            $sub->whereIn($deptColumn, $deptIds)
                ->orWhere($ownerColumn, $userId);
        });
    }

    /**
     * 单条资源读取/修改/删除校验：超级管理员 -> 资源所有者 -> 全部数据范围 -> 授权部门列表，均不满足抛 403。
     */
    public static function assertOwnerOrScope(
        AuthContext $auth,
        int|string $resourceOwnerId,
        ?int $resourceDeptId = null,
    ): void {
        if (self::isAllScope($auth)) {
            return;
        }

        if ((string) $auth->userId() === (string) $resourceOwnerId) {
            return;
        }

        if ($resourceDeptId !== null && in_array($resourceDeptId, self::allowedDeptIds($auth), true)) {
            return;
        }

        throw new ForbiddenException(Translator::trans('auth.insufficient_data_scope'));
    }

    /**
     * 写操作目标归属部门校验：非超管且非 ALL 数据范围时，禁止写入无权部门或将部门置空脱离管辖范围（抛 403）。
     */
    public static function assertDeptAllowed(AuthContext $auth, ?int $targetDeptId): void
    {
        if (self::isAllScope($auth)) {
            return;
        }

        if ($targetDeptId !== null && in_array($targetDeptId, self::allowedDeptIds($auth), true)) {
            return;
        }

        throw new ForbiddenException(Translator::trans('auth.target_dept_outside_scope'));
    }
}
