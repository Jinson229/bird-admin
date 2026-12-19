<?php

declare(strict_types=1);

return [
    'ok' => 'OK',
    'http' => [
        'bad_request' => 'Bad request',
        'unauthorized' => 'Authentication required',
        'forbidden' => 'Access denied',
        'not_found' => 'Resource not found',
        'route_not_found' => 'Route not found',
        'method_not_allowed' => 'Method not allowed',
        'conflict' => 'Resource conflict',
        'validation_failed' => 'Validation failed',
        'invalid_input' => 'Invalid input parameter',
        'too_many_requests' => 'Too many requests, please try again later',
        'internal_error' => 'Internal server error',
        'service_unavailable' => 'Service temporarily unavailable',
    ],
    'auth' => [
        'authentication_required' => 'Authentication required',
        'route_missing_permission' => 'Route is missing required permission metadata',
        'missing_permission' => 'Missing required permission: :permission',
        'insufficient_data_scope' => 'Insufficient data scope permission',
        'target_dept_outside_scope' => 'Target department is outside your data scope permission',
    ],
];
