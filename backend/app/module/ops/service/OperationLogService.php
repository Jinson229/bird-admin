<?php

declare(strict_types=1);

namespace app\module\ops\service;

use app\common\exception\NotFoundException;
use app\common\i18n\Translator;
use app\module\ops\table\OperationLogTable;
use app\module\system\api\UserApi;
use support\Container;

/**
 * 操作审计日志只读查询服务：
 * 全局安全审计视角（不受部门 DataScope 裁剪），严格隔离列表摘要列与详情载荷
 * （列表不返回 request_query/request_body/error_message/user_agent，防仅持 list 权限绕过 view 权限），
 * 并经 UserApi::findByIds() 单次批量补齐昵称防 N+1。
 */
final class OperationLogService
{
    private ?UserApi $userApi;

    public function __construct(?UserApi $userApi = null)
    {
        $this->userApi = $userApi;
    }

    /**
     * 分页查询操作日志摘要列表（严禁返回 request_query/request_body/error_message/user_agent）。
     *
     * @param array{
     *     page: int,
     *     page_size: int,
     *     username: ?string,
     *     method: ?string,
     *     path: ?string,
     *     route_name: ?string,
     *     permission_code: ?string,
     *     http_status: ?int,
     *     request_id: ?string,
     *     start_time: ?string,
     *     end_time: ?string,
     *     sort_by: string,
     *     sort_dir: 'asc'|'desc'
     * } $filters
     * @return array{items: list<array<string, mixed>>, total: int, page: int, page_size: int}
     */
    public function list(array $filters): array
    {
        $query = OperationLogTable::query(OperationLogTable::LIST_COLUMNS);

        if ($filters['username'] !== null) {
            $escaped = OperationLogTable::escapeLike($filters['username']);
            $query->where(OperationLogTable::COL_USERNAME, 'like', '%' . $escaped . '%');
        }
        if ($filters['method'] !== null) {
            $query->where(OperationLogTable::COL_METHOD, $filters['method']);
        }
        if ($filters['path'] !== null) {
            $escaped = OperationLogTable::escapeLike($filters['path']);
            $query->where(OperationLogTable::COL_PATH, 'like', '%' . $escaped . '%');
        }
        if ($filters['route_name'] !== null) {
            $query->where(OperationLogTable::COL_ROUTE_NAME, $filters['route_name']);
        }
        if ($filters['permission_code'] !== null) {
            $query->where(OperationLogTable::COL_PERMISSION_CODE, $filters['permission_code']);
        }
        if ($filters['http_status'] !== null) {
            $query->where(OperationLogTable::COL_HTTP_STATUS, $filters['http_status']);
        }
        if ($filters['request_id'] !== null) {
            $query->where(OperationLogTable::COL_REQUEST_ID, $filters['request_id']);
        }
        if ($filters['start_time'] !== null) {
            $query->where(OperationLogTable::COL_CREATED_AT, '>=', $filters['start_time']);
        }
        if ($filters['end_time'] !== null) {
            $query->where(OperationLogTable::COL_CREATED_AT, '<=', $filters['end_time']);
        }

        OperationLogTable::applySort($query, $filters['sort_by'], $filters['sort_dir']);
        $paged = OperationLogTable::paginate($query, $filters['page'], $filters['page_size'], OperationLogTable::LIST_COLUMNS);

        $nickMap = $this->loadNicknamesForRows($paged['items']);
        $items = [];
        foreach ($paged['items'] as $row) {
            $uid = isset($row[OperationLogTable::COL_USER_ID]) && is_numeric($row[OperationLogTable::COL_USER_ID])
                ? (int) $row[OperationLogTable::COL_USER_ID]
                : null;
            $items[] = OperationLogTable::normalizeListRow($row, $uid !== null ? ($nickMap[$uid] ?? null) : null);
        }

        return [
            'items' => $items,
            'total' => $paged['total'],
            'page' => $paged['page'],
            'page_size' => $paged['page_size'],
        ];
    }

    /**
     * 查询单条操作日志完整详情（含脱敏合法 JSON 的 request_query/request_body、error_message 与 user_agent）；不存在抛 404。
     *
     * @return array<string, mixed>
     */
    public function detail(int $id): array
    {
        $row = OperationLogTable::find($id, OperationLogTable::DETAIL_COLUMNS);
        if ($row === null) {
            throw new NotFoundException(Translator::trans('operation_log.not_found', [], 'ops'));
        }

        $nickMap = $this->loadNicknamesForRows([$row]);
        $uid = isset($row[OperationLogTable::COL_USER_ID]) && is_numeric($row[OperationLogTable::COL_USER_ID])
            ? (int) $row[OperationLogTable::COL_USER_ID]
            : null;

        return OperationLogTable::normalizeDetailRow($row, $uid !== null ? ($nickMap[$uid] ?? null) : null);
    }

    /**
     * 单次经 UserApi::findByIds() 批量补齐操作人最新昵称（零跨模块表查询、零 N+1）。
     *
     * @param list<array<string, mixed>> $rows
     * @return array<int, string|null>
     */
    private function loadNicknamesForRows(array $rows): array
    {
        $ids = [];
        foreach ($rows as $row) {
            if (isset($row[OperationLogTable::COL_USER_ID]) && is_numeric($row[OperationLogTable::COL_USER_ID])) {
                $uid = (int) $row[OperationLogTable::COL_USER_ID];
                if ($uid > 0) {
                    $ids[$uid] = $uid;
                }
            }
        }

        if ($ids === []) {
            return [];
        }

        $users = $this->resolveUserApi()->findByIds(array_values($ids));
        $result = [];
        foreach ($users as $uid => $user) {
            $result[(int) $uid] = $user['nickname'];
        }

        return $result;
    }

    private function resolveUserApi(): UserApi
    {
        if ($this->userApi !== null) {
            return $this->userApi;
        }

        $resolved = Container::get(UserApi::class);

        return $resolved instanceof UserApi ? $resolved : new UserApi();
    }
}
