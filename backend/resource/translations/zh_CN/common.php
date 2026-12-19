<?php

declare(strict_types=1);

return [
    'ok' => '操作成功',
    'http' => [
        'bad_request' => '请求参数有误',
        'unauthorized' => '请先登录后再继续操作',
        'forbidden' => '无权执行此操作',
        'not_found' => '请求的资源不存在',
        'route_not_found' => '请求的接口不存在',
        'method_not_allowed' => '当前接口不支持该请求方法',
        'conflict' => '数据冲突，请刷新后重试',
        'validation_failed' => '参数校验失败',
        'invalid_input' => '输入参数格式无效',
        'too_many_requests' => '请求过于频繁，请稍后再试',
        'internal_error' => '服务器内部错误，请稍后再试',
        'service_unavailable' => '服务暂不可用，请稍后再试',
    ],
    'auth' => [
        'authentication_required' => '请先登录后再继续操作',
        'route_missing_permission' => '路由缺少权限配置，拒绝访问',
        'missing_permission' => '缺少所需权限：:permission',
        'insufficient_data_scope' => '超出当前账号的数据权限范围',
        'target_dept_outside_scope' => '目标部门超出当前账号的数据权限范围',
    ],
];
