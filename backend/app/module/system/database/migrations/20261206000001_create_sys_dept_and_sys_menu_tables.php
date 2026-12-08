<?php

declare(strict_types=1);

use Phinx\Db\Adapter\MysqlAdapter;
use Phinx\Migration\AbstractMigration;

/**
 * 创建组织架构部门表 sys_dept 与动态权限菜单表 sys_menu。
 * - sys_dept 通过首尾斜杠物化路径 ancestors（"/" | "/1/2/"）支持索引前缀子树查询，
 *   并通过生成列 parent_id_key + 唯一索引 uk_sys_dept_parent_name 兜底含根节点在内的同父不重名。
 * - sys_menu 通过稳定唯一键 code 支持命令行幂等同步，不含隐式软删除列 deleted_at。
 */
final class CreateSysDeptAndSysMenuTables extends AbstractMigration
{
    public function up(): void
    {
        $deptTable = $this->table('sys_dept', [
            'id' => false,
            'primary_key' => ['id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '管理后台组织架构部门表',
        ]);

        $deptTable
            ->addColumn('id', 'biginteger', [
                'identity' => true,
                'signed' => false,
                'null' => false,
                'comment' => '主键 ID',
            ])
            ->addColumn('parent_id', 'biginteger', [
                'signed' => false,
                'null' => true,
                'default' => null,
                'comment' => '上级部门 ID（NULL 表示根部门）',
            ])
            ->addColumn('ancestors', 'string', [
                'limit' => 512,
                'null' => false,
                'default' => '/',
                'comment' => '首尾斜杠物化祖先路径（如 "/"、"/1/2/"）',
            ])
            ->addColumn('name', 'string', [
                'limit' => 64,
                'null' => false,
                'comment' => '部门名称',
            ])
            ->addColumn('sort', 'integer', [
                'signed' => false,
                'null' => false,
                'default' => 0,
                'comment' => '同级排序号（升序）',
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
            ->addIndex(['parent_id'], ['name' => 'idx_sys_dept_parent_id'])
            ->addIndex(['ancestors'], ['name' => 'idx_sys_dept_ancestors'])
            ->addIndex(['status'], ['name' => 'idx_sys_dept_status'])
            ->create();

        // MySQL 对 UNIQUE(parent_id, name) 允许多个 NULL 重复，通过生成列将 NULL 归一化为 0 实现数据库级同父唯一兜底
        $this->execute(
            'ALTER TABLE `sys_dept` '
            . 'ADD COLUMN `parent_id_key` BIGINT UNSIGNED GENERATED ALWAYS AS (COALESCE(`parent_id`, 0)) STORED '
            . "COMMENT '同父唯一索引衍生键（根部门映射为 0）' AFTER `parent_id`, "
            . 'ADD UNIQUE KEY `uk_sys_dept_parent_name` (`parent_id_key`, `name`)'
        );

        $menuTable = $this->table('sys_menu', [
            'id' => false,
            'primary_key' => ['id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '管理后台动态菜单与权限节点表',
        ]);

        $menuTable
            ->addColumn('id', 'biginteger', [
                'identity' => true,
                'signed' => false,
                'null' => false,
                'comment' => '主键 ID',
            ])
            ->addColumn('parent_id', 'biginteger', [
                'signed' => false,
                'null' => true,
                'default' => null,
                'comment' => '上级菜单 ID（NULL 表示顶层节点）',
            ])
            ->addColumn('code', 'string', [
                'limit' => 64,
                'null' => false,
                'comment' => '稳定全局唯一标识键（用于命令行幂等同步，创建后不可修改）',
            ])
            ->addColumn('type', 'integer', [
                'limit' => MysqlAdapter::INT_TINY,
                'signed' => false,
                'null' => false,
                'comment' => '节点类型：1 目录，2 页面菜单，3 按钮',
            ])
            ->addColumn('title', 'string', [
                'limit' => 64,
                'null' => false,
                'comment' => '展示标题',
            ])
            ->addColumn('icon', 'string', [
                'limit' => 64,
                'null' => true,
                'default' => null,
                'comment' => '白名单图标名称（按钮固定为 NULL）',
            ])
            ->addColumn('route_path', 'string', [
                'limit' => 128,
                'null' => true,
                'default' => null,
                'comment' => '前端站内相对路由路径（仅页面菜单必填）',
            ])
            ->addColumn('permission_code', 'string', [
                'limit' => 128,
                'null' => true,
                'default' => null,
                'comment' => '绑定后端权限码（目录固定为 NULL，按钮必填）',
            ])
            ->addColumn('sort', 'integer', [
                'signed' => false,
                'null' => false,
                'default' => 0,
                'comment' => '同级排序号（升序）',
            ])
            ->addColumn('visible', 'boolean', [
                'null' => false,
                'default' => true,
                'comment' => '是否在侧边栏显示（按钮归一化为 0）',
            ])
            ->addColumn('status', 'integer', [
                'limit' => MysqlAdapter::INT_TINY,
                'signed' => false,
                'null' => false,
                'default' => 1,
                'comment' => '状态：1 启用，0 禁用',
            ])
            ->addColumn('created_at', 'datetime', [
                'null' => false,
                'comment' => '创建时间',
            ])
            ->addColumn('updated_at', 'datetime', [
                'null' => false,
                'comment' => '更新时间',
            ])
            ->addIndex(['code'], ['unique' => true, 'name' => 'uk_sys_menu_code'])
            ->addIndex(['parent_id'], ['name' => 'idx_sys_menu_parent_id'])
            ->addIndex(['type'], ['name' => 'idx_sys_menu_type'])
            ->addIndex(['permission_code'], ['name' => 'idx_sys_menu_permission_code'])
            ->addIndex(['status'], ['name' => 'idx_sys_menu_status'])
            ->create();
    }

    public function down(): void
    {
        if ($this->hasTable('sys_menu')) {
            $this->table('sys_menu')->drop()->save();
        }
        if ($this->hasTable('sys_dept')) {
            $this->table('sys_dept')->drop()->save();
        }
    }
}
