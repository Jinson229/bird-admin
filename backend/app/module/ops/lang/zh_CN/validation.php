<?php

declare(strict_types=1);

return [
    'attributes' => [
        'username' => '用户名',
        'client_ip' => '客户端 IP',
        'request_id' => '请求 ID',
        'action' => '动作',
        'method' => '请求方法',
        'path' => '请求路径',
        'route_name' => '路由名称',
        'permission_code' => '权限码',
        'http_status' => 'HTTP 状态码',
        'start_time' => '开始时间',
        'end_time' => '结束时间',
    ],
    'custom_rules' => [
        'datetime_invalid' => ':field 必须为合法的日期时间格式（ISO 8601 或 Y-m-d H:i:s）。',
        'end_before_start' => '结束时间不能早于开始时间。',
        'string_required' => ':field 必须为字符串。',
        'max_length' => ':field 不能超过 :max 个字符。',
        'login_action_enum' => '动作必须为 login 或 logout。',
        'status_binary' => '状态必须为 0 或 1。',
        'method_enum' => '请求方法必须为 GET、POST、PUT、PATCH 或 DELETE。',
        'http_status_range' => 'HTTP 状态码必须为 100 至 599 之间的有效整数。',
        'sort_by_invalid' => '排序字段不在允许的排序白名单中。',
        'sort_dir_enum' => '排序方向必须为 asc 或 desc。',
    ],
];
