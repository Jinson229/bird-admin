# Spec Delta

## MODIFIED Requirements

### Requirement: 菜单详情、创建、编辑移动与受保护硬删除
系统 MUST 提供 `GET /api/v1/system/menus/{id}`（`system:menu:view`）、`POST /api/v1/system/menus`（`system:menu:create`）、`PUT /api/v1/system/menus/{id}`（`system:menu:update`）与 `DELETE /api/v1/system/menus/{id}`（`system:menu:delete`），强制完整字段规则、不可变 `code`、已注册权限码校验、严格父子类型嵌套矩阵与提交前整树结构校验，以统一锁序防御并发成环、有子菜单或仍被角色授权（`sys_role_menu`）引用时禁止删除（HTTP 409），并在所有菜单变更与同步事务内原子递增全局 `rbac_version`。

#### Scenario: 按完整字段规格与严格父子类型矩阵校验创建与编辑菜单
- **WHEN** 提交创建或编辑菜单请求（`code` 创建必填 `^[a-z0-9._-]{2,64}$` 唯一且编辑不可变更、`title` 1..64、`sort` 0..99999 默认 0、`visible` 布尔默认 `true` 且按钮归一化 `false`、`status` `0`/`1` 默认 `1`、`icon` 为白名单名或 `null`；目录 `type=1` 须 `route_path=null` 与 `permission_code=null` 且仅挂目录/菜单；页面菜单 `type=2` 必填单 `/` 站内 `route_path`、可选已注册 `permission_code` 且仅挂按钮；按钮 `type=3` 必填已注册 `permission_code`、`route_path=null`、`icon=null` 且父节点必为页面菜单）
- **THEN** 合法参数写入成功、原子递增 `rbac_version` 并返回 HTTP 200（`code` 重复返回 HTTP 409，不存在详情返回 HTTP 404）
- **AND** 编辑修改已有 `code`、引用未注册 `permission_code`、传入非白名单 `icon` 或空串、违反父子类型矩阵（含修改已有子节点节点为不兼容类型）、缺少必填项或字段越界均返回 HTTP 422 及字段级 `errors`

#### Scenario: 移动菜单父节点防并发成环及有子菜单禁止删除
- **WHEN** 尝试将菜单父节点设为自身或自身子孙（含双连接并发互移），或请求删除仍含子菜单或仍被 `sys_role_menu` 引用的节点（含并发角色绑定该菜单）
- **THEN** 事务锁协议拦截违规移动与删除并返回 HTTP 409 统一错误信封（无子节点且无角色引用的叶子节点可成功删除并递增 `rbac_version`）

#### Scenario: 普通菜单管理员无法修改授权拓扑提权
- **WHEN** 非超管创建、删除、同步菜单，或编辑 permission_code/status/parent_id/type/route_path
- **THEN** Service 返回 403；仅展示字段 title/icon/sort/visible 编辑可通过原 menu:update 权限执行；超管仍须通过字段及树结构校验
