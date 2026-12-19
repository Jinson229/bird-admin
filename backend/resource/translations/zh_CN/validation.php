<?php

declare(strict_types=1);

return [
    'pagination' => [
        'page_integer' => '页码必须为整数。',
        'page_min' => '页码不能小于 1。',
        'page_size_integer' => '每页条数必须为整数。',
        'page_size_min' => '每页条数不能小于 1。',
        'page_size_max' => '每页条数不能超过 :max。',
    ],
    'sort' => [
        'invalid_direction' => '排序方向无效。',
        'direction_in' => '排序方向必须为 asc 或 desc。',
        'invalid_field' => '排序字段无效。',
        'field_not_sortable' => '指定的排序字段不允许排序。',
    ],
    'data' => [
        'no_writable_fields' => '未提供可写入的有效字段。',
    ],
    'attributes' => [
        'page' => '页码',
        'page_size' => '每页条数',
        'sort_by' => '排序字段',
        'sort_dir' => '排序方向',
        'start_time' => '开始时间',
        'end_time' => '结束时间',
        'status' => '状态',
        'remark' => '备注',
    ],
];
