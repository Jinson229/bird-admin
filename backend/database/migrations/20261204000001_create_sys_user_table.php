<?php

declare(strict_types=1);

use Phinx\Db\Adapter\MysqlAdapter;
use Phinx\Migration\AbstractMigration;

/**
 * 创建管理员账号主表 sys_user。
 * 预留可空 dept_id 供第二阶段部门树扩展，维护 session_version 防止旧令牌复活与并发登录竞态，
 * 不含 created_by 及隐式软删除列 deleted_at。
 */
final class CreateSysUserTable extends AbstractMigration
{
    public function change(): void
    {
        $table = $this->table('sys_user', [
            'id' => false,
            'primary_key' => ['id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '管理后台管理员账号表',
        ]);

        $table
            ->addColumn('id', 'biginteger', [
                'identity' => true,
                'signed' => false,
                'null' => false,
                'comment' => '主键 ID',
            ])
            ->addColumn('username', 'string', [
                'limit' => 64,
                'null' => false,
                'comment' => '登录用户名（统一小写唯一）',
            ])
            ->addColumn('password_hash', 'string', [
                'limit' => 255,
                'null' => false,
                'comment' => '密码哈希',
            ])
            ->addColumn('nickname', 'string', [
                'limit' => 64,
                'null' => false,
                'default' => '',
                'comment' => '显示昵称',
            ])
            ->addColumn('email', 'string', [
                'limit' => 128,
                'null' => true,
                'default' => null,
                'comment' => '邮箱（可空）',
            ])
            ->addColumn('phone', 'string', [
                'limit' => 32,
                'null' => true,
                'default' => null,
                'comment' => '联系电话（可空）',
            ])
            ->addColumn('dept_id', 'biginteger', [
                'signed' => false,
                'null' => true,
                'default' => null,
                'comment' => '归属部门 ID（为部门树模块预留）',
            ])
            ->addColumn('status', 'integer', [
                'limit' => MysqlAdapter::INT_TINY,
                'signed' => false,
                'null' => false,
                'default' => 1,
                'comment' => '状态：1 启用，0 禁用',
            ])
            ->addColumn('is_super_admin', 'boolean', [
                'null' => false,
                'default' => false,
                'comment' => '是否为超级管理员',
            ])
            ->addColumn('session_version', 'integer', [
                'signed' => false,
                'null' => false,
                'default' => 1,
                'comment' => '持久化会话版本号，改密/禁用/强退递增',
            ])
            ->addColumn('remark', 'string', [
                'limit' => 255,
                'null' => false,
                'default' => '',
                'comment' => '备注',
            ])
            ->addColumn('last_login_at', 'datetime', [
                'null' => true,
                'default' => null,
                'comment' => '最近登录时间',
            ])
            ->addColumn('last_login_ip', 'string', [
                'limit' => 45,
                'null' => true,
                'default' => null,
                'comment' => '最近登录 IP（兼容 IPv6）',
            ])
            ->addColumn('created_at', 'datetime', [
                'null' => false,
                'comment' => '创建时间',
            ])
            ->addColumn('updated_at', 'datetime', [
                'null' => false,
                'comment' => '更新时间',
            ])
            ->addIndex(['username'], ['unique' => true, 'name' => 'uk_sys_user_username'])
            ->addIndex(['dept_id'], ['name' => 'idx_sys_user_dept_id'])
            ->addIndex(['status'], ['name' => 'idx_sys_user_status'])
            ->create();
    }
}
