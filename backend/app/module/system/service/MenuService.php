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
use app\module\system\enum\MenuType;
use app\module\system\enum\UserStatus;
use app\module\system\table\MenuTable;
use app\module\system\table\RbacMetaTable;
use app\module\system\table\RoleMenuTable;
use app\module\system\validator\MenuValidator;
use Illuminate\Database\QueryException;

/**
 * 动态菜单与权限节点领域服务：
 * - 提供非分页菜单树管理与已注册权限码下拉选项；
 * - 统一以 assertTreeInvariants() 守住严格 3x3 父子类型嵌套矩阵与无环不变量（供 CRUD 与命令行同步共用）；
 * - 提供自顶向下禁用/隐藏整子树截断与自底向上空壳目录裁剪的认证导航树构建算法。
 *
 * @phpstan-import-type NormalizedMenuRow from MenuTable
 * @phpstan-type LocalizedMenuRow array{
 *     id: int,
 *     parent_id: int|null,
 *     code: string,
 *     type: int,
 *     title: string,
 *     display_title: string,
 *     icon: string|null,
 *     route_path: string|null,
 *     permission_code: string|null,
 *     sort: int,
 *     visible: bool,
 *     status: int,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 * @phpstan-type NavigationMenuNode array{
 *     id: int,
 *     code: string,
 *     type: int,
 *     title: string,
 *     is_custom_title: bool,
 *     icon: string|null,
 *     route_path: string|null,
 *     permission_code: string|null,
 *     sort: int,
 *     children: list<mixed>
 * }
 */
final class MenuService
{
    private ?ModuleRegistry $registry;

    public function __construct(?ModuleRegistry $registry = null)
    {
        $this->registry = $registry;
    }

    /**
     * 判断菜单标题是否为运维手工改名或自定义新增菜单（方案 A1）：
     * - 未在模块清单声明（自定义菜单）返回 true；
     * - 与模块清单默认 title 不同（运维手工改名）返回 true；
     * - 与模块清单默认 title 一致（未改名内置菜单）返回 false。
     */
    public static function isCustomTitle(string $code, string $dbTitle, ?ModuleRegistry $registry = null): bool
    {
        $activeRegistry = self::ensureBootedRegistry($registry);
        $manifest = $activeRegistry->findMenuManifestByCode($code);
        if ($manifest === null) {
            return true;
        }

        return $manifest['title'] !== $dbTitle;
    }

    /**
     * 方案 A1 菜单展示标题解析：
     * 未手工改名的内置菜单按当前请求语言从所属模块 menus 语言包返回译文，
     * 运维手工改名、自定义菜单或缺失译文时保留数据库原始 title。
     */
    public static function resolveDisplayTitle(
        string $code,
        string $dbTitle,
        ?string $locale = null,
        ?ModuleRegistry $registry = null,
    ): string {
        $activeRegistry = self::ensureBootedRegistry($registry);
        $manifest = $activeRegistry->findMenuManifestByCode($code);
        if ($manifest === null || $manifest['title'] !== $dbTitle) {
            return $dbTitle;
        }

        $domain = Translator::moduleDomain($manifest['module'], 'menus');
        if (!Translator::has($code, $domain, $locale)) {
            return $dbTitle;
        }

        return Translator::trans($code, [], $domain, $locale);
    }

    /**
     * 查询菜单树（非分页，同级按 sort ASC, id ASC 排序；筛选命中的子节点自动保留祖先链路，
     * 保留原库 title 并附带按当前请求语言解析的只读 display_title，标题筛选同时匹配二者）。
     *
     * @param array{title: string|null, status: int|null, type: int|null} $filters
     * @return list<array<string, mixed>>
     */
    public function listTree(array $filters): array
    {
        $rows = MenuTable::listAllOrdered();
        if ($rows === []) {
            return [];
        }

        $registry = $this->resolveBootedRegistry();

        /** @var array<int, LocalizedMenuRow> $normalizedById */
        $normalizedById = [];
        foreach ($rows as $row) {
            $normalized = MenuTable::normalizeRow($row);
            $normalized['display_title'] = self::resolveDisplayTitle(
                $normalized['code'],
                $normalized['title'],
                null,
                $registry
            );
            $normalizedById[$normalized['id']] = $normalized;
        }

        $hasFilter = $filters['title'] !== null || $filters['status'] !== null || $filters['type'] !== null;
        if ($hasFilter) {
            $keptIds = $this->resolveMatchedIdsWithAncestors(
                $normalizedById,
                $filters['title'],
                $filters['status'],
                $filters['type']
            );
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
     * 返回模块注册表中全部已声明权限码选项，供前端菜单表单下拉选择。
     *
     * @return list<array{code: string, module: string}>
     */
    public function permissionOptions(): array
    {
        return $this->resolveRegistry()->permissionOptions();
    }

    /**
     * 复用无状态 SystemDefaultsInitializer 执行全模块菜单一键生成/幂等同步，返回统计明细。
     *
     * @return array{created: int, updated: int, skipped: int, reset: bool}
     */
    public function syncModuleMenus(AuthContext $actor, bool $resetDisplayMeta = false): array
    {
        self::assertSuperAdmin($actor);
        $initializer = new SystemDefaultsInitializer($this->resolveRegistry());
        $stats = $initializer->syncModuleMenus($resetDisplayMeta);

        return [
            'created' => $stats['created'],
            'updated' => $stats['updated'],
            'skipped' => $stats['skipped'],
            'reset' => $resetDisplayMeta,
        ];
    }

    /**
     * @return LocalizedMenuRow
     */
    public function detail(int $id): array
    {
        $row = MenuTable::find($id);
        if ($row === null) {
            throw new NotFoundException(Translator::trans('menu.not_found', [], 'system'));
        }

        $normalized = MenuTable::normalizeRow($row);
        $normalized['display_title'] = self::resolveDisplayTitle(
            $normalized['code'],
            $normalized['title'],
            null,
            $this->resolveBootedRegistry()
        );

        return $normalized;
    }

    /**
     * 在菜单树排他锁内创建菜单节点，校验 code 唯一、父节点合法与提交前全树不变量。
     *
     * @param array<string, mixed> $rawInput
     * @return LocalizedMenuRow
     */
    public function create(AuthContext $actor, array $rawInput): array
    {
        self::assertSuperAdmin($actor);
        $data = MenuValidator::validateCreate($rawInput, $this->resolveRegistry());

        try {
            /** @var int $createdId */
            $createdId = TransactionManager::run(static function () use ($data): int {
                $locked = MenuTable::lockAllForUpdate();

                foreach ($locked as $row) {
                    if ((string) $row[MenuTable::CODE] === $data['code']) {
                        throw new ConflictException(Translator::trans('menu.code_exists', [], 'system'));
                    }
                }

                $now = date('Y-m-d H:i:s');
                $provisional = $locked;
                $provisional[0] = [
                    MenuTable::ID => 0,
                    MenuTable::PARENT_ID => $data['parent_id'],
                    MenuTable::CODE => $data['code'],
                    MenuTable::TYPE => $data['type'],
                ];
                self::assertTreeInvariants($provisional);

                $menuId = (int) MenuTable::insertGetId([
                    MenuTable::PARENT_ID => $data['parent_id'],
                    MenuTable::CODE => $data['code'],
                    MenuTable::TYPE => $data['type'],
                    MenuTable::TITLE => $data['title'],
                    MenuTable::ICON => $data['icon'],
                    MenuTable::ROUTE_PATH => $data['route_path'],
                    MenuTable::PERMISSION_CODE => $data['permission_code'],
                    MenuTable::SORT => $data['sort'],
                    MenuTable::VISIBLE => $data['visible'] ? 1 : 0,
                    MenuTable::STATUS => $data['status'],
                    MenuTable::CREATED_AT => $now,
                    MenuTable::UPDATED_AT => $now,
                ]);
                RbacMetaTable::bumpVersion();

                return $menuId;
            });
        } catch (QueryException $e) {
            if (BaseTable::isDuplicateKeyException($e)) {
                throw new ConflictException(Translator::trans('menu.code_exists', [], 'system'), 40900, $e);
            }

            throw $e;
        }

        return $this->detail($createdId);
    }

    /**
     * 在菜单树排他锁内编辑菜单节点：拒绝修改不可变 code、拦截自指/子孙成环（409），
     * 并在提交前对完整菜单树执行严格 3x3 类型嵌套矩阵校验（含已有子节点冲突返 422）。
     *
     * @param array<string, mixed> $rawInput
     * @return LocalizedMenuRow
     */
    public function update(AuthContext $actor, int $id, array $rawInput): array
    {
        $registry = $this->resolveRegistry();

        TransactionManager::run(static function () use ($actor, $id, $rawInput, $registry): void {
            $locked = MenuTable::lockAllForUpdate();
            if (!isset($locked[$id])) {
                throw new NotFoundException(Translator::trans('menu.not_found', [], 'system'));
            }

            $existing = $locked[$id];
            $existingCode = (string) $existing[MenuTable::CODE];
            $data = MenuValidator::validateUpdate($rawInput, $existingCode, $registry);
            if (!$actor->isSuperAdmin()) {
                $normalizedExisting = MenuTable::normalizeRow($existing);
                foreach (['parent_id', 'type', 'route_path', 'permission_code', 'status'] as $field) {
                    if ($data[$field] !== $normalizedExisting[$field]) {
                        throw new ForbiddenException(Translator::trans('menu.only_super_admin_change_auth', [], 'system'));
                    }
                }
            }

            $provisional = $locked;
            $provisional[$id][MenuTable::PARENT_ID] = $data['parent_id'];
            $provisional[$id][MenuTable::TYPE] = $data['type'];

            self::assertTreeInvariants($provisional);

            MenuTable::updateById($id, [
                MenuTable::PARENT_ID => $data['parent_id'],
                MenuTable::TYPE => $data['type'],
                MenuTable::TITLE => $data['title'],
                MenuTable::ICON => $data['icon'],
                MenuTable::ROUTE_PATH => $data['route_path'],
                MenuTable::PERMISSION_CODE => $data['permission_code'],
                MenuTable::SORT => $data['sort'],
                MenuTable::VISIBLE => $data['visible'] ? 1 : 0,
                MenuTable::STATUS => $data['status'],
                MenuTable::UPDATED_AT => date('Y-m-d H:i:s'),
            ]);
            RbacMetaTable::bumpVersion();
        });

        return $this->detail($id);
    }

    /**
     * 受保护硬删除菜单：事务排他锁内存在子菜单时拒绝删除并返回 HTTP 409。
     */
    public function delete(AuthContext $actor, int $id): void
    {
        self::assertSuperAdmin($actor);
        TransactionManager::run(static function () use ($id): void {
            $locked = MenuTable::lockAllForUpdate();
            if (!isset($locked[$id])) {
                throw new NotFoundException(Translator::trans('menu.not_found', [], 'system'));
            }

            foreach ($locked as $candidateId => $row) {
                if ($candidateId === $id) {
                    continue;
                }
                if (isset($row[MenuTable::PARENT_ID]) && (int) $row[MenuTable::PARENT_ID] === $id) {
                    throw new ConflictException(Translator::trans('menu.cannot_delete_with_children', [], 'system'));
                }
            }

            if (RoleMenuTable::existsByMenuIdForShare($id)) {
                throw new ConflictException(Translator::trans('menu.cannot_delete_referenced_by_role', [], 'system'));
            }

            MenuTable::deleteById($id);
            RbacMetaTable::bumpVersion();
        });
    }

    private static function assertSuperAdmin(AuthContext $actor): void
    {
        if (!$actor->isSuperAdmin()) {
            throw new ForbiddenException(Translator::trans('menu.only_super_admin_manage_topology', [], 'system'));
        }
    }

    /**
     * 构建当前登录用户可见的多级导航菜单树：
     * 1. 自顶向下从根节点遍历，遇禁用（status != 1）或隐藏（visible != true）直接截断整棵子树；
     * 2. 对页面菜单（type=2）校验超管/空权限/持有权限码；
     * 3. 自底向上裁剪无任何可见子节点的空壳目录（type=1）。
     *
     * @return list<array<string, mixed>>
     */
    public function buildNavigationTree(AuthContext $auth): array
    {
        $rows = MenuTable::findAllOrderedForNavigation();
        if ($rows === []) {
            return [];
        }

        /** @var array<int, list<NormalizedMenuRow>> $childrenByParent */
        $childrenByParent = [];
        foreach ($rows as $row) {
            $normalized = MenuTable::normalizeRow($row);
            $parentKey = $normalized['parent_id'] ?? 0;
            $childrenByParent[$parentKey][] = $normalized;
        }

        return $this->buildVisibleNavBranch($childrenByParent, 0, $auth);
    }

    /**
     * 对完整菜单行集（含同步节点与手工新增节点）执行全树结构不变量校验：
     * - 校验全部 parent_id 指向存在的节点；
     * - 校验森林无环（成环抛 ConflictException 409）；
     * - 校验全部父子关系满足严格 3x3 类型嵌套矩阵（违例抛 ValidationException 422）。
     *
     * @param array<int, array<string, mixed>> $rowsById
     */
    public static function assertTreeInvariants(array $rowsById): void
    {
        // 1. 校验父节点存在性与自指/祖先环路
        foreach ($rowsById as $nodeId => $row) {
            $parentId = isset($row[MenuTable::PARENT_ID]) ? (int) $row[MenuTable::PARENT_ID] : null;
            if ($parentId === null) {
                continue;
            }
            if ($parentId === $nodeId) {
                throw new ConflictException(Translator::trans(
                    'menu.cannot_be_own_parent',
                    ['code' => (string) ($row[MenuTable::CODE] ?? ''), 'id' => $nodeId],
                    'system'
                ));
            }
            if (!isset($rowsById[$parentId])) {
                throw new ValidationException(
                    Translator::trans('menu.parent_not_found', [], 'system'),
                    [
                        'parent_id' => [Translator::trans('menu.parent_not_found_detail', [], 'system')],
                    ]
                );
            }

            $visited = [$nodeId => true];
            $cursor = $parentId;
            while ($cursor !== null && isset($rowsById[$cursor])) {
                if (isset($visited[$cursor])) {
                    throw new ConflictException(Translator::trans(
                        'menu.circular_hierarchy',
                        ['code' => (string) ($row[MenuTable::CODE] ?? ''), 'id' => $nodeId],
                        'system'
                    ));
                }
                $visited[$cursor] = true;
                $nextParent = $rowsById[$cursor][MenuTable::PARENT_ID] ?? null;
                $cursor = $nextParent !== null ? (int) $nextParent : null;
            }
        }

        // 2. 校验全树每个节点的父子类型嵌套矩阵（覆盖修改类型后与已有手工子节点的冲突）
        foreach ($rowsById as $nodeId => $row) {
            $parentId = isset($row[MenuTable::PARENT_ID]) ? (int) $row[MenuTable::PARENT_ID] : null;
            $parentType = $parentId !== null ? (int) $rowsById[$parentId][MenuTable::TYPE] : null;
            $nodeType = (int) $row[MenuTable::TYPE];

            if (!ModuleRegistry::isValidMenuParentChildTypes($parentType, $nodeType)) {
                $code = (string) ($row[MenuTable::CODE] ?? '');
                $parentCode = $parentId !== null ? (string) ($rowsById[$parentId][MenuTable::CODE] ?? '') : 'root';
                $parentTypeLabel = $parentType !== null ? (string) $parentType : 'null';

                throw new ValidationException(
                    Translator::trans(
                        'menu.invalid_parent_child_type',
                        [
                            'code' => $code,
                            'id' => $nodeId,
                            'type' => $nodeType,
                            'parent' => $parentCode,
                            'parent_type' => $parentTypeLabel,
                        ],
                        'system'
                    ),
                    [
                        'type' => [
                            Translator::trans(
                                'menu.invalid_parent_child_type_detail',
                                [
                                    'code' => $code,
                                    'type' => $nodeType,
                                    'parent' => $parentCode,
                                    'parent_type' => $parentTypeLabel,
                                ],
                                'system'
                            ),
                        ],
                    ]
                );
            }
        }
    }

    /**
     * @param array<int, list<NormalizedMenuRow>> $childrenByParent
     * @return list<array<string, mixed>>
     */
    private function buildVisibleNavBranch(array $childrenByParent, int $parentId, AuthContext $auth): array
    {
        $registry = $this->resolveBootedRegistry();
        $branch = [];
        foreach ($childrenByParent[$parentId] ?? [] as $node) {
            // 自顶向下截断：父节点被禁用或隐藏时，其全部子孙均不进入导航树
            if ($node['status'] !== UserStatus::ENABLED->value || !$node['visible']) {
                continue;
            }

            if ($node['type'] === MenuType::MENU->value) {
                $perm = $node['permission_code'];
                if ($perm !== null && !$auth->isSuperAdmin() && !$auth->hasPermission($perm)) {
                    continue;
                }

                $branch[] = [
                    'id' => $node['id'],
                    'code' => $node['code'],
                    'type' => $node['type'],
                    'title' => self::resolveDisplayTitle($node['code'], $node['title'], null, $registry),
                    'is_custom_title' => self::isCustomTitle($node['code'], $node['title'], $registry),
                    'icon' => $node['icon'],
                    'route_path' => $node['route_path'],
                    'permission_code' => $node['permission_code'],
                    'sort' => $node['sort'],
                    'children' => [],
                ];
                continue;
            }

            if ($node['type'] === MenuType::DIRECTORY->value) {
                $visibleChildren = $this->buildVisibleNavBranch($childrenByParent, $node['id'], $auth);
                // 自底向上裁剪无可见子菜单的空壳目录
                if ($visibleChildren === []) {
                    continue;
                }

                $branch[] = [
                    'id' => $node['id'],
                    'code' => $node['code'],
                    'type' => $node['type'],
                    'title' => self::resolveDisplayTitle($node['code'], $node['title'], null, $registry),
                    'is_custom_title' => self::isCustomTitle($node['code'], $node['title'], $registry),
                    'icon' => $node['icon'],
                    'route_path' => null,
                    'permission_code' => null,
                    'sort' => $node['sort'],
                    'children' => $visibleChildren,
                ];
            }
        }

        return $branch;
    }

    /**
     * @param array<int, LocalizedMenuRow> $nodesById
     * @return array<int, true>
     */
    private function resolveMatchedIdsWithAncestors(
        array $nodesById,
        ?string $titleFilter,
        ?int $statusFilter,
        ?int $typeFilter,
    ): array {
        $kept = [];
        $needle = $titleFilter !== null ? mb_strtolower($titleFilter) : null;

        foreach ($nodesById as $id => $node) {
            if ($statusFilter !== null && $node['status'] !== $statusFilter) {
                continue;
            }
            if ($typeFilter !== null && $node['type'] !== $typeFilter) {
                continue;
            }
            if (
                $needle !== null
                && !str_contains(mb_strtolower($node['title']), $needle)
                && !str_contains(mb_strtolower($node['display_title']), $needle)
            ) {
                continue;
            }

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
     * @param array<int, LocalizedMenuRow> $nodesById
     * @return list<array<string, mixed>>
     */
    private function assembleTree(array $nodesById): array
    {
        /** @var array<int, list<LocalizedMenuRow>> $childrenByParent */
        $childrenByParent = [];
        foreach ($nodesById as $node) {
            $parentId = $node['parent_id'];
            $parentKey = ($parentId !== null && isset($nodesById[$parentId])) ? $parentId : 0;
            $childrenByParent[$parentKey][] = $node;
        }

        return $this->buildTreeBranch($childrenByParent, 0);
    }

    /**
     * @param array<int, list<LocalizedMenuRow>> $childrenByParent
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

    private function resolveRegistry(): ModuleRegistry
    {
        return $this->registry ?? ModuleRegistry::instance();
    }

    private function resolveBootedRegistry(): ModuleRegistry
    {
        return self::ensureBootedRegistry($this->registry);
    }

    private static function ensureBootedRegistry(?ModuleRegistry $registry = null): ModuleRegistry
    {
        $resolved = $registry ?? ModuleRegistry::instance();
        if (!$resolved->isBooted()) {
            $resolved->loadFromDirectory(dirname(__DIR__, 2));
        }
        Translator::registerFromRegistry($resolved);

        return $resolved;
    }
}
