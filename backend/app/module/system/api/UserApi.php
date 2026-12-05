<?php

declare(strict_types=1);

namespace app\module\system\api;

use app\module\system\service\UserService;
use app\module\system\table\UserTable;
use support\Container;

/**
 * system 模块对外显式薄门面（非魔术代理）：供声明了 requires: ['system'] 的下游模块批量查询管理员脱敏摘要。
 *
 * @phpstan-import-type UserSummaryRow from UserTable
 */
final class UserApi
{
    /**
     * 按管理员 ID 列表一次性批量查询脱敏摘要（以 ID 为键，自动去重，空数组短路不查库）。
     *
     * @param list<int> $ids
     * @return array<int, UserSummaryRow>
     */
    public static function findByIds(array $ids): array
    {
        $resolved = Container::get(UserService::class);
        $service = $resolved instanceof UserService ? $resolved : new UserService();

        return $service->findSummariesByIds($ids);
    }
}
