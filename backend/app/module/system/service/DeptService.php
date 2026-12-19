<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\database\BaseTable;
use app\common\database\TransactionManager;
use app\common\exception\ConflictException;
use app\common\exception\NotFoundException;
use app\common\exception\ValidationException;
use app\common\i18n\Translator;
use app\module\system\enum\UserStatus;
use app\module\system\table\DeptTable;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\RoleDeptTable;
use app\module\system\table\UserTable;
use Illuminate\Database\QueryException;

/**
 * 组织架构部门树领域服务：
 * - 提供非分页部门树筛选查询与已认证脱敏下拉选项树；
 * - 统一在事务内按 id ASC FOR UPDATE 锁定部门树，维护首尾斜杠物化路径、512 字节长度边界、
 *   同父唯一性、对称父子状态不变量与 sys_dept -> sys_user 并发删除护栏。
 *
 * @phpstan-import-type NormalizedDeptRow from DeptTable
 * @phpstan-import-type DeptSummaryRow from DeptTable
 */
final class DeptService
{
    /**
     * 查询部门树（非分页，同级按 sort ASC, id ASC 排序；筛选命中的子节点自动保留祖先链路）。
     *
     * @param array{name: string|null, status: int|null} $filters
     * @return list<array<string, mixed>>
     */
    public function listTree(array $filters): array
    {
        $rows = DeptTable::listAllOrdered();
        if ($rows === []) {
            return [];
        }

        /** @var array<int, NormalizedDeptRow> $normalizedById */
        $normalizedById = [];
        foreach ($rows as $row) {
            $normalized = DeptTable::normalizeRow($row);
            $normalizedById[$normalized['id']] = $normalized;
        }

        $hasFilter = $filters['name'] !== null || $filters['status'] !== null;
        if ($hasFilter) {
            $keptIds = $this->resolveMatchedIdsWithAncestors($normalizedById, $filters['name'], $filters['status']);
            if ($keptIds === []) {
                return [];
            }
            $filtered = [];
            foreach ($normalizedById as $id => $node) {
                if (isset($keptIds[$id])) {
                    $filtered[$id] = $node;
                }
            }
            $normalizedById = $filtered;
        }

        return $this->assembleTree($normalizedById);
    }

    /**
     * 查询仅含启用态部门的最小脱敏选项树（供用户管理等跨页面下拉选择器消费）。
     *
     * @return list<array<string, mixed>>
     */
    public function listEnabledOptions(): array
    {
        $rows = DeptTable::listAllOrdered();
        if ($rows === []) {
            return [];
        }

        /** @var array<int, list<array<string, mixed>>> $childrenByParent */
        $childrenByParent = [];
        foreach ($rows as $row) {
            $normalized = DeptTable::normalizeRow($row);
            $parentKey = $normalized['parent_id'] ?? 0;
            $childrenByParent[$parentKey][] = $normalized;
        }

        return $this->buildEnabledOptionChildren($childrenByParent, 0);
    }

    /**
     * @return NormalizedDeptRow
     */
    public function detail(int $id): array
    {
        $row = DeptTable::find($id);
        if ($row === null) {
            throw new NotFoundException(Translator::trans('dept.not_found', [], 'system'));
        }

        return DeptTable::normalizeRow($row);
    }

    /**
     * 在部门树排他锁内创建根部门或子部门，自动计算首尾斜杠 ancestors 并校验唯一性、路径长度与父部门启用态。
     *
     * @param array{name: string, parent_id: int|null, sort: int, status: int, remark: string} $data
     * @return NormalizedDeptRow
     */
    public function create(array $data): array
    {
        try {
            /** @var int $createdId */
            $createdId = TransactionManager::run(function () use ($data): int {
                $locked = DeptTable::lockAllForUpdate();

                $parentId = $data['parent_id'];
                $ancestors = '/';
                if ($parentId !== null) {
                    if (!isset($locked[$parentId])) {
                        $message = Translator::trans('dept.parent_not_found', [], 'system');

                        throw new ValidationException($message, [
                            'parent_id' => [$message],
                        ]);
                    }

                    $parent = $locked[$parentId];
                    if ($data['status'] === UserStatus::ENABLED->value && (int) $parent[DeptTable::STATUS] !== UserStatus::ENABLED->value) {
                        throw new ConflictException(Translator::trans('dept.cannot_create_enabled_under_disabled', [], 'system'));
                    }

                    $ancestors = ((string) $parent[DeptTable::ANCESTORS]) . $parentId . '/';
                    self::assertAncestorsLength($ancestors);
                }

                self::assertSiblingNameUnique($locked, $parentId, $data['name'], null);

                $now = date('Y-m-d H:i:s');
                $deptId = (int) DeptTable::insertGetId([
                    DeptTable::PARENT_ID => $parentId,
                    DeptTable::ANCESTORS => $ancestors,
                    DeptTable::NAME => $data['name'],
                    DeptTable::SORT => $data['sort'],
                    DeptTable::STATUS => $data['status'],
                    DeptTable::REMARK => $data['remark'],
                    DeptTable::CREATED_AT => $now,
                    DeptTable::UPDATED_AT => $now,
                ]);
                RbacMetaTable::bumpVersion();

                return $deptId;
            });
        } catch (QueryException $e) {
            if (BaseTable::isDuplicateKeyException($e)) {
                throw new ConflictException(Translator::trans('dept.sibling_name_exists', [], 'system'), 40900, $e);
            }

            throw $e;
        }

        return $this->detail($createdId);
    }

    /**
     * 在部门树排他锁内编辑部门资料、移动父节点并原子重算子树 ancestors，
     * 严格校验防成环、512 字节路径上限与「启用态节点祖先必为启用态」对称不变量。
     *
     * @param array{
     *     name: string,
     *     has_parent_id: bool,
     *     parent_id: int|null,
     *     has_sort: bool,
     *     sort: int,
     *     status: int,
     *     has_remark: bool,
     *     remark: string
     * } $data
     * @return NormalizedDeptRow
     */
    public function update(int $id, array $data): array
    {
        try {
            TransactionManager::run(function () use ($id, $data): void {
                $locked = DeptTable::lockAllForUpdate();
                if (!isset($locked[$id])) {
                    throw new NotFoundException(Translator::trans('dept.not_found', [], 'system'));
                }

                $current = $locked[$id];
                $oldParentId = isset($current[DeptTable::PARENT_ID]) ? (int) $current[DeptTable::PARENT_ID] : null;
                $oldAncestors = (string) $current[DeptTable::ANCESTORS];
                $oldPrefix = $oldAncestors . $id . '/';

                $targetParentId = $data['has_parent_id'] ? $data['parent_id'] : $oldParentId;
                $newAncestors = $oldAncestors;
                $parentChanged = $targetParentId !== $oldParentId;

                if ($targetParentId !== null) {
                    if ($targetParentId === $id) {
                        throw new ConflictException(Translator::trans('dept.cannot_be_own_parent', [], 'system'));
                    }
                    if (!isset($locked[$targetParentId])) {
                        $message = Translator::trans('dept.parent_not_found', [], 'system');

                        throw new ValidationException($message, [
                            'parent_id' => [$message],
                        ]);
                    }

                    $targetParent = $locked[$targetParentId];
                    $targetParentAncestors = (string) $targetParent[DeptTable::ANCESTORS];
                    if (str_starts_with($targetParentAncestors, $oldPrefix)) {
                        throw new ConflictException(Translator::trans('dept.cannot_move_under_descendant', [], 'system'));
                    }

                    if ($data['status'] === UserStatus::ENABLED->value && (int) $targetParent[DeptTable::STATUS] !== UserStatus::ENABLED->value) {
                        throw new ConflictException(Translator::trans('dept.cannot_enable_under_disabled_parent', [], 'system'));
                    }

                    $newAncestors = $targetParentAncestors . $targetParentId . '/';
                } else {
                    $newAncestors = '/';
                }

                // 禁用部门时：若子树内仍存在启用态子部门，拒绝以维持全局启用链不变量
                if ($data['status'] === UserStatus::DISABLED->value) {
                    foreach ($locked as $candidateId => $candidateRow) {
                        if ($candidateId === $id) {
                            continue;
                        }
                        if (
                            str_starts_with((string) $candidateRow[DeptTable::ANCESTORS], $oldPrefix)
                            && (int) $candidateRow[DeptTable::STATUS] === UserStatus::ENABLED->value
                        ) {
                            throw new ConflictException(Translator::trans('dept.cannot_disable_with_enabled_children', [], 'system'));
                        }
                    }
                }

                self::assertSiblingNameUnique($locked, $targetParentId, $data['name'], $id);

                /** @var array<int, string> $descendantAncestorsUpdates */
                $descendantAncestorsUpdates = [];
                if ($parentChanged) {
                    self::assertAncestorsLength($newAncestors);
                    $newPrefix = $newAncestors . $id . '/';
                    foreach ($locked as $candidateId => $candidateRow) {
                        if ($candidateId === $id) {
                            continue;
                        }
                        $candidateAncestors = (string) $candidateRow[DeptTable::ANCESTORS];
                        if (str_starts_with($candidateAncestors, $oldPrefix)) {
                            $recomputed = $newPrefix . substr($candidateAncestors, strlen($oldPrefix));
                            self::assertAncestorsLength($recomputed);
                            $descendantAncestorsUpdates[$candidateId] = $recomputed;
                        }
                    }
                }

                $now = date('Y-m-d H:i:s');
                $updateFields = [
                    DeptTable::PARENT_ID => $targetParentId,
                    DeptTable::ANCESTORS => $newAncestors,
                    DeptTable::NAME => $data['name'],
                    DeptTable::STATUS => $data['status'],
                    DeptTable::UPDATED_AT => $now,
                ];
                if ($data['has_sort']) {
                    $updateFields[DeptTable::SORT] = $data['sort'];
                }
                if ($data['has_remark']) {
                    $updateFields[DeptTable::REMARK] = $data['remark'];
                }

                DeptTable::updateById($id, $updateFields);

                foreach ($descendantAncestorsUpdates as $descId => $recomputedAncestors) {
                    DeptTable::updateById($descId, [
                        DeptTable::ANCESTORS => $recomputedAncestors,
                        DeptTable::UPDATED_AT => $now,
                    ]);
                }

                RbacMetaTable::bumpVersion();
            });
        } catch (QueryException $e) {
            if (BaseTable::isDuplicateKeyException($e)) {
                throw new ConflictException(Translator::trans('dept.sibling_name_exists', [], 'system'), 40900, $e);
            }

            throw $e;
        }

        return $this->detail($id);
    }

    /**
     * 受保护硬删除部门：遵循 sys_dept FOR UPDATE -> sys_user FOR SHARE 锁顺序，
     * 存在子部门或管理员归属时拒绝删除返回 HTTP 409。
     */
    public function delete(int $id): void
    {
        TransactionManager::run(static function () use ($id): void {
            $locked = DeptTable::lockAllForUpdate();
            if (!isset($locked[$id])) {
                throw new NotFoundException(Translator::trans('dept.not_found', [], 'system'));
            }

            foreach ($locked as $candidateId => $candidateRow) {
                if ($candidateId === $id) {
                    continue;
                }
                if (isset($candidateRow[DeptTable::PARENT_ID]) && (int) $candidateRow[DeptTable::PARENT_ID] === $id) {
                    throw new ConflictException(Translator::trans('dept.cannot_delete_with_children', [], 'system'));
                }
            }

            if (RoleDeptTable::existsByDeptIdForShare($id)) {
                throw new ConflictException(Translator::trans('dept.cannot_delete_referenced_by_role', [], 'system'));
            }

            if (UserTable::existsByDeptIdForShare($id)) {
                throw new ConflictException(Translator::trans('dept.cannot_delete_with_users', [], 'system'));
            }

            DeptTable::deleteById($id);
            RbacMetaTable::bumpVersion();
        });
    }

    /**
     * 批量按部门 ID 集合获取脱敏摘要映射（单次 SQL，防 N+1）。
     *
     * @param list<int> $ids
     * @return array<int, DeptSummaryRow>
     */
    public function findSummariesByIds(array $ids): array
    {
        return DeptTable::findSummariesByIds($ids);
    }

    /**
     * 依据物化路径前缀一次性解析自身及全部子孙部门 ID 集合。
     *
     * @return list<int>
     */
    public function getDescendantIds(int $deptId): array
    {
        return DeptTable::findDescendantIds($deptId);
    }

    /**
     * @param array<int, NormalizedDeptRow> $nodesById
     * @return array<int, true>
     */
    private function resolveMatchedIdsWithAncestors(array $nodesById, ?string $nameFilter, ?int $statusFilter): array
    {
        $kept = [];
        $needle = $nameFilter !== null ? mb_strtolower($nameFilter) : null;

        foreach ($nodesById as $id => $node) {
            if ($statusFilter !== null && $node['status'] !== $statusFilter) {
                continue;
            }
            if ($needle !== null && !str_contains(mb_strtolower($node['name']), $needle)) {
                continue;
            }

            // 命中节点沿 parent_id 向上保留全部祖先以维持树形结构完整
            $cursor = $id;
            $visited = [];
            while (isset($nodesById[$cursor]) && !isset($visited[$cursor])) {
                $visited[$cursor] = true;
                $kept[$cursor] = true;
                $parentId = $nodesById[$cursor]['parent_id'];
                if ($parentId === null) {
                    break;
                }
                $cursor = $parentId;
            }
        }

        return $kept;
    }

    /**
     * @param array<int, NormalizedDeptRow> $nodesById
     * @return list<array<string, mixed>>
     */
    private function assembleTree(array $nodesById): array
    {
        /** @var array<int, list<NormalizedDeptRow>> $childrenByParent */
        $childrenByParent = [];
        foreach ($nodesById as $node) {
            $parentId = $node['parent_id'];
            $parentKey = ($parentId !== null && isset($nodesById[$parentId])) ? $parentId : 0;
            $childrenByParent[$parentKey][] = $node;
        }

        return $this->buildTreeBranch($childrenByParent, 0);
    }

    /**
     * @param array<int, list<NormalizedDeptRow>> $childrenByParent
     * @return list<array<string, mixed>>
     */
    private function buildTreeBranch(array $childrenByParent, int $parentId): array
    {
        $branch = [];
        foreach ($childrenByParent[$parentId] ?? [] as $node) {
            $item = $node;
            $item['children'] = $this->buildTreeBranch($childrenByParent, $node['id']);
            $branch[] = $item;
        }

        return $branch;
    }

    /**
     * 自顶向下构建启用态最小部门选项树（遇禁用部门直接截断其子树）。
     *
     * @param array<int, list<array<string, mixed>>> $childrenByParent
     * @return list<array<string, mixed>>
     */
    private function buildEnabledOptionChildren(array $childrenByParent, int $parentId): array
    {
        $result = [];
        foreach ($childrenByParent[$parentId] ?? [] as $node) {
            if ((int) $node['status'] !== UserStatus::ENABLED->value) {
                continue;
            }
            $id = (int) $node['id'];
            $result[] = [
                'id' => $id,
                'parent_id' => $node['parent_id'],
                'name' => $node['name'],
                'sort' => (int) $node['sort'],
                'children' => $this->buildEnabledOptionChildren($childrenByParent, $id),
            ];
        }

        return $result;
    }

    /**
     * @param array<int, array<string, mixed>> $locked
     */
    private static function assertSiblingNameUnique(array $locked, ?int $parentId, string $name, ?int $ignoreId): void
    {
        $normalizedTarget = mb_strtolower($name);
        foreach ($locked as $candidateId => $row) {
            if ($ignoreId !== null && $candidateId === $ignoreId) {
                continue;
            }
            $candidateParent = isset($row[DeptTable::PARENT_ID]) ? (int) $row[DeptTable::PARENT_ID] : null;
            if ($candidateParent === $parentId && mb_strtolower((string) $row[DeptTable::NAME]) === $normalizedTarget) {
                throw new ConflictException(Translator::trans('dept.sibling_name_exists', [], 'system'));
            }
        }
    }

    private static function assertAncestorsLength(string $ancestors): void
    {
        if (strlen($ancestors) > DeptTable::MAX_ANCESTORS_LENGTH) {
            $message = Translator::trans('dept.hierarchy_path_too_long', [], 'system');

            throw new ValidationException($message, [
                'parent_id' => [$message],
            ]);
        }
    }
}
