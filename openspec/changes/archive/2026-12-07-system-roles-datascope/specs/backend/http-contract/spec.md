# Spec Delta

## ADDED Requirements

### Requirement: 数据范围守卫查询过滤与写入部门校验
后端认证基座 `DataScopeGuard` MUST 在既有单条资源归属校验（`assertOwnerOrScope`）基础上，提供显式 Query Builder 列表过滤入口（`applyToQuery`）与写入目标部门范围校验入口（`assertDeptAllowed`），统一支撑 5 档数据权限在列表、单条详情与写操作上的强一致执行。

#### Scenario: applyToQuery 按 5 档数据范围注入显式分组条件
- **WHEN** 列表查询调用 `DataScopeGuard::applyToQuery($query, $auth, $deptColumn, $ownerColumn)`
- **THEN** 超级管理员或 `data_scope.all === true` 不追加过滤；具备非空 `dept_ids` 时追加显式分组条件 `($deptColumn IN (dept_ids) OR $ownerColumn = userId)`；仅本人（`self_only`）时限定 `$ownerColumn = userId`

#### Scenario: assertDeptAllowed 校验写操作目标归属部门防越权
- **WHEN** 非超管且非 `ALL` 数据范围的管理员尝试将资源写入不在自身 `dept_ids` 内的目标部门或尝试将部门置空（`null`）
- **THEN** `DataScopeGuard::assertDeptAllowed()` 抛出 HTTP 403 `ForbiddenException`；超级管理员、拥有 `all === true` 或目标部门在授权 `dept_ids` 内时放行
