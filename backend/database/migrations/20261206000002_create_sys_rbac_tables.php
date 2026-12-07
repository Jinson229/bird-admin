<?php

declare(strict_types=1);

use Phinx\Db\Adapter\MysqlAdapter;
use Phinx\Migration\AbstractMigration;

/**
 * 创建 RBAC 角色与数据权限核心表：
 * - sys_role：角色主表（不可变唯一 code，5 档 data_scope 默认 4=仅本人）
 * - sys_user_role / sys_role_menu / sys_role_dept：多对多关联表（均建双向联合主键与反向查询索引防全表扫描）
 * - sys_rbac_meta：单行全局 RBAC 版本表（id=1，驱动鉴权缓存强一致回源重算）
 */
final class CreateSysRbacTables extends AbstractMigration
{
    public function up(): void
    {
        $roleTable = $this->table('sys_role', [
            'id' => false,
            'primary_key' => ['id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '管理后台角色表',
        ]);

        $roleTable
            ->addColumn('id', 'biginteger', [
                'identity' => true,
                'signed' => false,
                'null' => false,
                'comment' => '主键 ID',
            ])
            ->addColumn('code', 'string', [
                'limit' => 64,
                'null' => false,
                'comment' => '角色唯一编码（小写，创建后不可修改）',
            ])
            ->addColumn('name', 'string', [
                'limit' => 64,
                'null' => false,
                'comment' => '角色名称',
            ])
            ->addColumn('data_scope', 'integer', [
                'limit' => MysqlAdapter::INT_TINY,
                'signed' => false,
                'null' => false,
                'default' => 4,
                'comment' => '数据权限范围：1 全部，2 本部门及以下，3 仅本部门，4 仅本人，5 自定义部门',
            ])
            ->addColumn('sort', 'integer', [
                'signed' => false,
                'null' => false,
                'default' => 0,
                'comment' => '排序号（升序）',
            ])
            ->addColumn('status', 'integer', [
                'limit' => MysqlAdapter::INT_TINY,
                'signed' => false,
                'null' => false,
                'default' => 1,
                'comment' => '状态：1 启用，0 禁用',
            ])
            ->addColumn('remark', 'string', [
                'limit' => 255,
                'null' => false,
                'default' => '',
                'comment' => '备注',
            ])
            ->addColumn('created_at', 'datetime', [
                'null' => false,
                'comment' => '创建时间',
            ])
            ->addColumn('updated_at', 'datetime', [
                'null' => false,
                'comment' => '更新时间',
            ])
            ->addIndex(['code'], ['unique' => true, 'name' => 'uk_sys_role_code'])
            ->addIndex(['status'], ['name' => 'idx_sys_role_status'])
            ->create();

        $userRoleTable = $this->table('sys_user_role', [
            'id' => false,
            'primary_key' => ['user_id', 'role_id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '管理员与角色关联表',
        ]);
        $userRoleTable
            ->addColumn('user_id', 'biginteger', ['signed' => false, 'null' => false, 'comment' => '管理员 ID'])
            ->addColumn('role_id', 'biginteger', ['signed' => false, 'null' => false, 'comment' => '角色 ID'])
            ->addIndex(['role_id'], ['name' => 'idx_sys_user_role_role_id'])
            ->create();

        $roleMenuTable = $this->table('sys_role_menu', [
            'id' => false,
            'primary_key' => ['role_id', 'menu_id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '角色与菜单权限关联表',
        ]);
        $roleMenuTable
            ->addColumn('role_id', 'biginteger', ['signed' => false, 'null' => false, 'comment' => '角色 ID'])
            ->addColumn('menu_id', 'biginteger', ['signed' => false, 'null' => false, 'comment' => '菜单 ID'])
            ->addIndex(['menu_id'], ['name' => 'idx_sys_role_menu_menu_id'])
            ->create();

        $roleDeptTable = $this->table('sys_role_dept', [
            'id' => false,
            'primary_key' => ['role_id', 'dept_id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '角色自定义数据权限部门关联表',
        ]);
        $roleDeptTable
            ->addColumn('role_id', 'biginteger', ['signed' => false, 'null' => false, 'comment' => '角色 ID'])
            ->addColumn('dept_id', 'biginteger', ['signed' => false, 'null' => false, 'comment' => '部门 ID'])
            ->addIndex(['dept_id'], ['name' => 'idx_sys_role_dept_dept_id'])
            ->create();

        $rbacMetaTable = $this->table('sys_rbac_meta', [
            'id' => false,
            'primary_key' => ['id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => 'RBAC 全局权限版本号单行元数据表',
        ]);
        $rbacMetaTable
            ->addColumn('id', 'integer', [
                'limit' => MysqlAdapter::INT_TINY,
                'signed' => false,
                'null' => false,
                'comment' => '固定主键 1',
            ])
            ->addColumn('rbac_version', 'biginteger', [
                'signed' => false,
                'null' => false,
                'default' => 1,
                'comment' => '全局单调递增权限版本号',
            ])
            ->addColumn('updated_at', 'datetime', [
                'null' => false,
                'comment' => '最近递增时间',
            ])
            ->create();

        $now = date('Y-m-d H:i:s');
        $this->execute(sprintf(
            "INSERT INTO `sys_rbac_meta` (`id`, `rbac_version`, `updated_at`) VALUES (1, 1, '%s')",
            $now
        ));
    }

    public function down(): void
    {
        foreach (['sys_rbac_meta', 'sys_role_dept', 'sys_role_menu', 'sys_user_role', 'sys_role'] as $tableName) {
            if ($this->hasTable($tableName)) {
                $this->table($tableName)->drop()->save();
            }
        }
    }
}
