<?php

declare(strict_types=1);

namespace app\module\system\api;

use app\module\system\service\DeptService;
use app\module\system\table\DeptTable;
use support\Container;

/**
 * system 模块对外暴露的部门显式薄门面。
 * 供声明了 requires => ['system'] 的其他模块按显式具名方法批量查询部门摘要与解析子树 ID，防 N+1 且零魔术代理。
 *
 * @phpstan-import-type DeptSummaryRow from DeptTable
 */
final class DeptApi
{
    private ?DeptService $deptService;

    public function __construct(?DeptService $deptService = null)
    {
        $this->deptService = $deptService;
    }

    /**
     * 按部门 ID 集合单次 SQL 批量查询脱敏部门摘要映射（自动去重，空数组不查库）。
     *
     * @param list<int> $ids
     * @return array<int, DeptSummaryRow>
     */
    public function findByIds(array $ids): array
    {
        return $this->resolveDeptService()->findSummariesByIds($ids);
    }

    /**
     * 按部门 ID 经物化路径前缀一次解析自身及全部子孙部门 ID 集合。
     *
     * @return list<int>
     */
    public function getDescendantIds(int $deptId): array
    {
        return $this->resolveDeptService()->getDescendantIds($deptId);
    }

    private function resolveDeptService(): DeptService
    {
        if ($this->deptService !== null) {
            return $this->deptService;
        }

        $resolved = Container::get(DeptService::class);

        return $resolved instanceof DeptService ? $resolved : new DeptService();
    }
}
