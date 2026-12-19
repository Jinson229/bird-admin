<?php

declare(strict_types=1);

return [
    'pagination' => [
        'page_integer' => 'The page field must be an integer.',
        'page_min' => 'The page field must be at least 1.',
        'page_size_integer' => 'The page_size field must be an integer.',
        'page_size_min' => 'The page_size field must be at least 1.',
        'page_size_max' => 'The page_size field must not exceed :max.',
    ],
    'sort' => [
        'invalid_direction' => 'Invalid sort direction.',
        'direction_in' => 'The sort_dir field must be asc or desc.',
        'invalid_field' => 'Invalid sort field.',
        'field_not_sortable' => 'The selected sort_by field is not sortable.',
    ],
    'data' => [
        'no_writable_fields' => 'No writable fields provided.',
    ],
    'attributes' => [
        'page' => 'page',
        'page_size' => 'page size',
        'sort_by' => 'sort field',
        'sort_dir' => 'sort direction',
        'start_time' => 'start time',
        'end_time' => 'end time',
        'status' => 'status',
        'remark' => 'remark',
    ],
];
