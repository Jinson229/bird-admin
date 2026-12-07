# Spec Delta

## MODIFIED Requirements

### Requirement: 部门受保护硬删除与并发用户绑定协调协议
系统 MUST 提供需权限码 `system:dept:delete` 的 `DELETE /api/v1/system/depts/{id}` 接口，并与用户绑定及角色自定义部门绑定共享统一事务锁协议（`sys_dept → sys_role → sys_user → sys_rbac_meta`）：事务内按 `id ASC FOR UPDATE` 锁定 `sys_dept` 后检查目标不存在（HTTP 404）、存在子部门、存在角色自定义数据权限引用（`sys_role_dept`）或存在管理员归属（`sys_user`）时拒绝删除并返回 HTTP 409；部门树创建、编辑或删除事务提交时 MUST 原子递增全局 `rbac_version`。

#### Scenario: 删除无子部门且无用户归属的叶子部门成功
- **WHEN** 具备 `system:dept:delete` 权限的管理员删除既无子部门、无角色自定义数据权限引用又无管理员归属的部门
- **THEN** 系统永久删除该部门、原子递增 `rbac_version` 并返回 HTTP 200 与响应头 `X-Request-Id`

#### Scenario: 存在子部门、已有管理员归属或并发绑定该部门时禁止删除返回 HTTP 409
- **WHEN** 目标部门存在任意子部门、仍被 `sys_role_dept` 引用、已有管理员 `dept_id` 指向该部门，或与另一事务并发将该部门绑定给角色或管理员
- **THEN** 统一锁协议保证要么绑定先提交导致删除返回 HTTP 409、要么删除先提交导致绑定返回 HTTP 422，绝不产生悬空 `dept_id`

## ADDED Requirements

### Requirement: 部门停用与既有数据范围语义
部门停用 MUST 阻止新的用户归属，不撤销既有角色数据范围；CUSTOM 只包含精确 ID，范围查询保留本人。

#### Scenario: 部门禁用和 CUSTOM 精确集合的含义
- **WHEN** 已绑定的部门禁用，或角色 CUSTOM 仅包含父部门 A
- **THEN** 禁用阻止新的用户归属而不撤销既有部门范围；CUSTOM 只包含显式 A，不包含子树，查询始终保留本人
