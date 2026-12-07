<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\database\TransactionManager;
use app\common\module\ModuleRegistry;
use app\module\system\enum\MenuType;
use app\module\system\enum\UserStatus;
use app\module\system\table\DeptTable;
use app\module\system\table\MenuTable;
use app\module\system\table\RbacMetaTable;

/**
 * 系统默认组织与全模块菜单的无状态初始化/同步服务。
 * 供 system:sync-menus、system:init-defaults 以及后续整站安装引导命令统一复用，确保幂等与强一致。
 */
final class SystemDefaultsInitializer
{
    public const string DEFAULT_ROOT_DEPT_NAME = '总公司';

    private ?ModuleRegistry $registry;

    public function __construct(?ModuleRegistry $registry = null)
    {
        $this->registry = $registry;
    }

    /**
     * 幂等初始化默认根部门：若 sys_dept 已存在任意根部门（parent_id IS NULL）则直接跳过。
     *
     * @return array{status: 'created'|'skipped', id: int, name: string}
     */
    public function ensureDefaultRootDept(string $rootName = self::DEFAULT_ROOT_DEPT_NAME): array
    {
        $trimmedName = trim($rootName);
        if ($trimmedName === '') {
            $trimmedName = self::DEFAULT_ROOT_DEPT_NAME;
        }

        /** @var array{status: 'created'|'skipped', id: int, name: string} $result */
        $result = TransactionManager::run(static function () use ($trimmedName): array {
            $locked = DeptTable::lockAllForUpdate();

            foreach ($locked as $id => $row) {
                if (!isset($row[DeptTable::PARENT_ID])) {
                    return [
                        'status' => 'skipped',
                        'id' => $id,
                        'name' => (string) $row[DeptTable::NAME],
                    ];
                }
            }

            $now = date('Y-m-d H:i:s');
            $createdId = (int) DeptTable::insertGetId([
                DeptTable::PARENT_ID => null,
                DeptTable::ANCESTORS => '/',
                DeptTable::NAME => $trimmedName,
                DeptTable::SORT => 0,
                DeptTable::STATUS => UserStatus::ENABLED->value,
                DeptTable::REMARK => '默认组织根节点',
                DeptTable::CREATED_AT => $now,
                DeptTable::UPDATED_AT => $now,
            ]);

            return [
                'status' => 'created',
                'id' => $createdId,
                'name' => $trimmedName,
            ];
        });

        return $result;
    }

    /**
     * 扫描 ModuleRegistry 聚合的全部模块 menus 清单并幂等同步至 sys_menu：
     * - 缺失 code 自动按父子拓扑插入（含已删模块菜单自动重建恢复）；
     * - 已有 code（默认 reset=false）仅更新技术契约字段（type/route_path/permission_code），保留运维自定义的 title/icon/sort/visible/status/parent_id；
     * - 已有 code（reset=true）同步重置展示属性、层级及 status=1 回模块清单默认值；
     * - 事务提交前对完整 sys_menu（含手工新增节点）执行 MenuService::assertTreeInvariants()，任一结构冲突整批回滚。
     *
     * @return array{created: int, updated: int, skipped: int}
     */
    public function syncModuleMenus(bool $resetDisplayMeta = false): array
    {
        $registry = $this->resolveRegistry();
        if (!$registry->isBooted()) {
            $registry->loadFromDirectory(dirname(__DIR__, 2));
        }

        $manifestMenus = $registry->menus();

        /** @var array{created: int, updated: int, skipped: int} $stats */
        $stats = TransactionManager::run(static function () use ($manifestMenus, $resetDisplayMeta): array {
            $rowsById = MenuTable::lockAllForUpdate();

            /** @var array<string, int> $codeToId */
            $codeToId = [];
            foreach ($rowsById as $id => $row) {
                $codeToId[(string) $row[MenuTable::CODE]] = $id;
            }

            $created = 0;
            $updated = 0;
            $skipped = 0;
            $now = date('Y-m-d H:i:s');

            foreach ($manifestMenus as $manifest) {
                $code = $manifest['code'];
                $parentCode = $manifest['parent_code'];
                $manifestParentId = $parentCode !== null ? ($codeToId[$parentCode] ?? null) : null;
                $manifestVisibleInt = $manifest['visible'] ? 1 : 0;

                if (!isset($codeToId[$code])) {
                    $newRow = [
                        MenuTable::PARENT_ID => $manifestParentId,
                        MenuTable::CODE => $code,
                        MenuTable::TYPE => $manifest['type'],
                        MenuTable::TITLE => $manifest['title'],
                        MenuTable::ICON => $manifest['icon'],
                        MenuTable::ROUTE_PATH => $manifest['route_path'],
                        MenuTable::PERMISSION_CODE => $manifest['permission_code'],
                        MenuTable::SORT => $manifest['sort'],
                        MenuTable::VISIBLE => $manifestVisibleInt,
                        MenuTable::STATUS => UserStatus::ENABLED->value,
                        MenuTable::CREATED_AT => $now,
                        MenuTable::UPDATED_AT => $now,
                    ];
                    $newId = (int) MenuTable::insertGetId($newRow);
                    $newRow[MenuTable::ID] = $newId;
                    $rowsById[$newId] = $newRow;
                    $codeToId[$code] = $newId;
                    $created++;
                    continue;
                }

                $existingId = $codeToId[$code];
                $existing = $rowsById[$existingId];

                if ($resetDisplayMeta) {
                    $desired = [
                        MenuTable::PARENT_ID => $manifestParentId,
                        MenuTable::TYPE => $manifest['type'],
                        MenuTable::TITLE => $manifest['title'],
                        MenuTable::ICON => $manifest['icon'],
                        MenuTable::ROUTE_PATH => $manifest['route_path'],
                        MenuTable::PERMISSION_CODE => $manifest['permission_code'],
                        MenuTable::SORT => $manifest['sort'],
                        MenuTable::VISIBLE => $manifestVisibleInt,
                        MenuTable::STATUS => UserStatus::ENABLED->value,
                    ];

                    if (self::hasRowDiff($existing, $desired)) {
                        $desired[MenuTable::UPDATED_AT] = $now;
                        MenuTable::updateById($existingId, $desired);
                        $rowsById[$existingId] = array_merge($existing, $desired);
                        $updated++;
                    } else {
                        $skipped++;
                    }
                    continue;
                }

                // 默认保留运维自定义展示属性（title/icon/sort/visible/status/parent_id），仅同步代码侧技术契约字段
                $techDesired = [
                    MenuTable::TYPE => $manifest['type'],
                    MenuTable::ROUTE_PATH => $manifest['route_path'],
                    MenuTable::PERMISSION_CODE => $manifest['permission_code'],
                ];
                if ($manifest['type'] === MenuType::BUTTON->value) {
                    $techDesired[MenuTable::ICON] = null;
                    $techDesired[MenuTable::VISIBLE] = 0;
                }

                if (self::hasRowDiff($existing, $techDesired)) {
                    $techDesired[MenuTable::UPDATED_AT] = $now;
                    MenuTable::updateById($existingId, $techDesired);
                    $rowsById[$existingId] = array_merge($existing, $techDesired);
                    $updated++;
                } else {
                    $skipped++;
                }
            }

            // 提交前对完整菜单树（含同步节点与运维手工节点）执行严格结构不变量校验，违规整批回滚
            MenuService::assertTreeInvariants($rowsById);

            if ($created > 0 || $updated > 0) {
                RbacMetaTable::bumpVersion();
            }

            return [
                'created' => $created,
                'updated' => $updated,
                'skipped' => $skipped,
            ];
        });

        return $stats;
    }

    /**
     * @param array<string, mixed> $existing
     * @param array<string, mixed> $desired
     */
    private static function hasRowDiff(array $existing, array $desired): bool
    {
        foreach ($desired as $column => $value) {
            $current = $existing[$column] ?? null;
            if (is_int($value)) {
                if ($current === null || (int) $current !== $value) {
                    return true;
                }
            } elseif ($value === null) {
                if ($current !== null) {
                    return true;
                }
            } elseif ((string) $current !== (string) $value) {
                return true;
            }
        }

        return false;
    }

    private function resolveRegistry(): ModuleRegistry
    {
        return $this->registry ?? ModuleRegistry::instance();
    }
}
