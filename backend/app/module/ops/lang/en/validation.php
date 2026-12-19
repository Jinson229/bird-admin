<?php

declare(strict_types=1);

return [
    'attributes' => [
        'username' => 'username',
        'client_ip' => 'client IP',
        'request_id' => 'request ID',
        'action' => 'action',
        'method' => 'HTTP method',
        'path' => 'path',
        'route_name' => 'route name',
        'permission_code' => 'permission code',
        'http_status' => 'HTTP status',
        'start_time' => 'start time',
        'end_time' => 'end time',
    ],
    'custom_rules' => [
        'datetime_invalid' => ':field must be a valid datetime string (ISO 8601 or Y-m-d H:i:s).',
        'end_before_start' => 'end_time must be greater than or equal to start_time.',
        'string_required' => ':field must be a string.',
        'max_length' => ':field must not exceed :max characters.',
        'login_action_enum' => 'action must be either login or logout.',
        'status_binary' => 'status must be 0 or 1.',
        'method_enum' => 'method must be one of GET, POST, PUT, PATCH, DELETE.',
        'http_status_range' => 'http_status must be a valid HTTP status code (100-599).',
        'sort_by_invalid' => 'sort_by is not in allowed sortable columns.',
        'sort_dir_enum' => 'sort_dir must be asc or desc.',
    ],
];
