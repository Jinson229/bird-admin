<?php

declare(strict_types=1);

use Phinx\Db\Adapter\MysqlAdapter;
use Phinx\Migration\AbstractMigration;

/**
 * 创建 ops 运维模块只追加审计日志表：ops_login_log 与 ops_operation_log。
 * 时间列全库统一使用 created_at 并建索引以支撑时间段检索与 ops:prune-logs 分块清理。
 */
final class CreateOpsAuditLogTables extends AbstractMigration
{
    public function up(): void
    {
        $this->table('ops_login_log', [
            'id' => false,
            'primary_key' => ['id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '管理员登录与登出审计日志表（只追加不可变）',
        ])
            ->addColumn('id', 'biginteger', [
                'signed' => false,
                'identity' => true,
                'null' => false,
                'comment' => '主键 ID',
            ])
            ->addColumn('user_id', 'biginteger', [
                'signed' => false,
                'null' => true,
                'default' => null,
                'comment' => '管理员 ID（账号不存在登录失败时为 NULL）',
            ])
            ->addColumn('username', 'string', [
                'limit' => 64,
                'null' => false,
                'default' => '',
                'comment' => '尝试/执行认证的规范化用户名快照',
            ])
            ->addColumn('action', 'string', [
                'limit' => 16,
                'null' => false,
                'default' => 'login',
                'comment' => '动作类型：login / logout',
            ])
            ->addColumn('status', 'integer', [
                'limit' => MysqlAdapter::INT_TINY,
                'signed' => false,
                'null' => false,
                'default' => 0,
                'comment' => '认证结果：1 成功，0 失败',
            ])
            ->addColumn('reason', 'string', [
                'limit' => 64,
                'null' => false,
                'default' => '',
                'comment' => '失败原因码（成功为空串）',
            ])
            ->addColumn('client_ip', 'string', [
                'limit' => 45,
                'null' => false,
                'default' => '',
                'comment' => '客户端 IP',
            ])
            ->addColumn('user_agent', 'string', [
                'limit' => 512,
                'null' => false,
                'default' => '',
                'comment' => '客户端 User-Agent（UTF-8 安全截断至 512 字节）',
            ])
            ->addColumn('request_id', 'string', [
                'limit' => 64,
                'null' => true,
                'default' => null,
                'comment' => '链路追踪 X-Request-Id',
            ])
            ->addColumn('created_at', 'datetime', [
                'null' => false,
                'comment' => '日志创建时间（Asia/Shanghai）',
            ])
            ->addIndex(['user_id'], ['name' => 'idx_ops_login_log_user_id'])
            ->addIndex(['username'], ['name' => 'idx_ops_login_log_username'])
            ->addIndex(['action'], ['name' => 'idx_ops_login_log_action'])
            ->addIndex(['status'], ['name' => 'idx_ops_login_log_status'])
            ->addIndex(['request_id'], ['name' => 'idx_ops_login_log_request_id'])
            ->addIndex(['created_at'], ['name' => 'idx_ops_login_log_created_at'])
            ->create();

        $this->table('ops_operation_log', [
            'id' => false,
            'primary_key' => ['id'],
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'comment' => '后台操作审计日志表（只追加不可变）',
        ])
            ->addColumn('id', 'biginteger', [
                'signed' => false,
                'identity' => true,
                'null' => false,
                'comment' => '主键 ID',
            ])
            ->addColumn('user_id', 'biginteger', [
                'signed' => false,
                'null' => true,
                'default' => null,
                'comment' => '操作人 ID',
            ])
            ->addColumn('username', 'string', [
                'limit' => 64,
                'null' => false,
                'default' => '',
                'comment' => '操作人用户名快照',
            ])
            ->addColumn('method', 'string', [
                'limit' => 10,
                'null' => false,
                'default' => '',
                'comment' => 'HTTP 请求方法',
            ])
            ->addColumn('path', 'string', [
                'limit' => 255,
                'null' => false,
                'default' => '',
                'comment' => '请求路径（不含查询串）',
            ])
            ->addColumn('route_name', 'string', [
                'limit' => 128,
                'null' => true,
                'default' => null,
                'comment' => 'Webman 路由名',
            ])
            ->addColumn('permission_code', 'string', [
                'limit' => 128,
                'null' => true,
                'default' => null,
                'comment' => '路由权限码',
            ])
            ->addColumn('action_label', 'string', [
                'limit' => 64,
                'null' => false,
                'default' => '',
                'comment' => '来自 #[AuditLog] 或路由名的操作描述',
            ])
            ->addColumn('request_query', 'text', [
                'null' => true,
                'default' => null,
                'comment' => '脱敏且 <=8192 字节合法 JSON 的查询参数',
            ])
            ->addColumn('request_body', 'text', [
                'null' => true,
                'default' => null,
                'comment' => '脱敏且 <=8192 字节合法 JSON 的请求体',
            ])
            ->addColumn('http_status', 'integer', [
                'limit' => MysqlAdapter::INT_SMALL,
                'signed' => false,
                'null' => false,
                'default' => 200,
                'comment' => 'HTTP 响应状态码',
            ])
            ->addColumn('response_code', 'integer', [
                'signed' => true,
                'null' => false,
                'default' => 0,
                'comment' => '业务响应信封 code',
            ])
            ->addColumn('error_message', 'string', [
                'limit' => 255,
                'null' => false,
                'default' => '',
                'comment' => '脱敏后的错误摘要（不含 SQL 与堆栈）',
            ])
            ->addColumn('duration_ms', 'integer', [
                'signed' => false,
                'null' => false,
                'default' => 0,
                'comment' => '请求处理耗时（毫秒）',
            ])
            ->addColumn('client_ip', 'string', [
                'limit' => 45,
                'null' => false,
                'default' => '',
                'comment' => '客户端 IP',
            ])
            ->addColumn('user_agent', 'string', [
                'limit' => 512,
                'null' => false,
                'default' => '',
                'comment' => '客户端 User-Agent（UTF-8 安全截断至 512 字节）',
            ])
            ->addColumn('request_id', 'string', [
                'limit' => 64,
                'null' => true,
                'default' => null,
                'comment' => '链路追踪 X-Request-Id',
            ])
            ->addColumn('created_at', 'datetime', [
                'null' => false,
                'comment' => '日志创建时间（Asia/Shanghai）',
            ])
            ->addIndex(['user_id'], ['name' => 'idx_ops_op_log_user_id'])
            ->addIndex(['username'], ['name' => 'idx_ops_op_log_username'])
            ->addIndex(['method'], ['name' => 'idx_ops_op_log_method'])
            ->addIndex(['permission_code'], ['name' => 'idx_ops_op_log_perm'])
            ->addIndex(['http_status'], ['name' => 'idx_ops_op_log_http_status'])
            ->addIndex(['request_id'], ['name' => 'idx_ops_op_log_request_id'])
            ->addIndex(['created_at'], ['name' => 'idx_ops_op_log_created_at'])
            ->create();
    }

    public function down(): void
    {
        if ($this->hasTable('ops_operation_log')) {
            $this->table('ops_operation_log')->drop()->save();
        }
        if ($this->hasTable('ops_login_log')) {
            $this->table('ops_login_log')->drop()->save();
        }
    }
}
