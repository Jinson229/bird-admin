<?php

declare(strict_types=1);

namespace app\module\ops\service;

use app\common\exception\NotFoundException;
use app\common\i18n\Translator;
use app\module\ops\table\LoginLogTable;
use app\module\system\api\UserApi;
use support\Container;

/**
 * 登录审计日志只读查询服务：
 * 全局安全审计视角（不受部门 DataScope 裁剪，确保外部攻击试探与登录失败日志完整可见），
 * 严格隔离列表摘要列（不含 user_agent）与详情列，并经 UserApi::findByIds() 单次批量补齐昵称防 N+1。
 */
final class LoginLogService
{
    private ?UserApi $userApi;

    public function __construct(?UserApi $userApi = null)
    {
        $this->userApi = $userApi;
    }

    /**
     * 分页查询登录日志摘要列表（不含 user_agent）。
     *
     * @param array{
     *     page: int,
     *     page_size: int,
     *     username: ?string,
     *     client_ip: ?string,
     *     action: ?string,
     *     status: ?int,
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
        $query = LoginLogTable::query(LoginLogTable::LIST_COLUMNS);

        if ($filters['username'] !== null) {
            $escaped = LoginLogTable::escapeLike($filters['username']);
            $query->where(LoginLogTable::COL_USERNAME, 'like', '%' . $escaped . '%');
        }
        if ($filters['client_ip'] !== null) {
            $escaped = LoginLogTable::escapeLike($filters['client_ip']);
            $query->where(LoginLogTable::COL_CLIENT_IP, 'like', '%' . $escaped . '%');
        }
        if ($filters['action'] !== null) {
            $query->where(LoginLogTable::COL_ACTION, $filters['action']);
        }
        if ($filters['status'] !== null) {
            $query->where(LoginLogTable::COL_STATUS, $filters['status']);
        }
        if ($filters['request_id'] !== null) {
            $query->where(LoginLogTable::COL_REQUEST_ID, $filters['request_id']);
        }
        if ($filters['start_time'] !== null) {
            $query->where(LoginLogTable::COL_CREATED_AT, '>=', $filters['start_time']);
        }
        if ($filters['end_time'] !== null) {
            $query->where(LoginLogTable::COL_CREATED_AT, '<=', $filters['end_time']);
        }

        LoginLogTable::applySort($query, $filters['sort_by'], $filters['sort_dir']);
        $paged = LoginLogTable::paginate($query, $filters['page'], $filters['page_size'], LoginLogTable::LIST_COLUMNS);

        $nickMap = $this->loadNicknamesForRows($paged['items']);
        $items = [];
        foreach ($paged['items'] as $row) {
            $uid = isset($row[LoginLogTable::COL_USER_ID]) && is_numeric($row[LoginLogTable::COL_USER_ID])
                ? (int) $row[LoginLogTable::COL_USER_ID]
                : null;
            $items[] = LoginLogTable::normalizeListRow($row, $uid !== null ? ($nickMap[$uid] ?? null) : null);
        }

        return [
            'items' => $items,
            'total' => $paged['total'],
            'page' => $paged['page'],
            'page_size' => $paged['page_size'],
        ];
    }

    /**
     * 查询单条登录日志完整详情（含 user_agent）；不存在抛 HTTP 404。
     *
     * @return array<string, mixed>
     */
    public function detail(int $id): array
    {
        $row = LoginLogTable::find($id, LoginLogTable::DETAIL_COLUMNS);
        if ($row === null) {
            throw new NotFoundException(Translator::trans('login_log.not_found', [], 'ops'));
        }

        $nickMap = $this->loadNicknamesForRows([$row]);
        $uid = isset($row[LoginLogTable::COL_USER_ID]) && is_numeric($row[LoginLogTable::COL_USER_ID])
            ? (int) $row[LoginLogTable::COL_USER_ID]
            : null;

        return LoginLogTable::normalizeDetailRow($row, $uid !== null ? ($nickMap[$uid] ?? null) : null);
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
            if (isset($row[LoginLogTable::COL_USER_ID]) && is_numeric($row[LoginLogTable::COL_USER_ID])) {
                $uid = (int) $row[LoginLogTable::COL_USER_ID];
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
