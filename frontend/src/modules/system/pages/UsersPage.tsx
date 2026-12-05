import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import { PermissionGuard } from '@/common/auth/PermissionGuard';
import { EmptyView, ErrorView, LoadingView } from '@/common/components/StateViews';
import { ApiError } from '@/common/http/errors';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  deleteSystemUser,
  kickSystemUser,
  listSystemUsers,
  updateSystemUser,
} from '../api/users';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog';
import { ResetPasswordDialog } from '../components/ResetPasswordDialog';
import { UserFormDialog } from '../components/UserFormDialog';
import type {
  SortDirection,
  SystemUserRecord,
  UserListQuery,
  UserSortField,
} from '../types';

type PendingConfirmAction =
  | { type: 'delete'; user: SystemUserRecord }
  | { type: 'kick'; user: SystemUserRecord }
  | { type: 'toggle-status'; user: SystemUserRecord; nextStatus: 0 | 1 };

/**
 * 管理员账号管理页面：
 * - 服务端列表通过 TanStack Query 绑定查询参数与 AbortSignal 消除筛选/翻页竞态；
 * - 本地筛选输入、弹窗与确认操作状态显式分离；
 * - 全部操作按钮统一走 PermissionGuard 按权限码控制显隐。
 */
export function UsersPage() {
  const queryClient = useQueryClient();

  // 本地筛选表单输入（点击搜索或回车后才提交到服务端查询参数）
  const [usernameInput, setUsernameInput] = useState('');
  const [nicknameInput, setNicknameInput] = useState('');
  const [statusInput, setStatusInput] = useState<'' | '0' | '1'>('');

  // 实际驱动服务端查询的参数状态
  const [query, setQuery] = useState<UserListQuery>({
    page: 1,
    page_size: 20,
    username: '',
    nickname: '',
    status: '',
    sort_by: 'id',
    sort_dir: 'desc',
  });

  // 弹窗本地 UI 状态
  const [formOpen, setFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<SystemUserRecord | null>(null);
  const [resetTarget, setResetTarget] = useState<SystemUserRecord | null>(null);
  const [confirmAction, setConfirmAction] = useState<PendingConfirmAction | null>(null);

  const usersQuery = useQuery({
    queryKey: ['system', 'users', query] as const,
    queryFn: ({ signal }) => listSystemUsers(query, signal),
  });

  const invalidateUsers = () => {
    void queryClient.invalidateQueries({ queryKey: ['system', 'users'] });
  };

  const handleSearch = () => {
    setQuery((prev) => ({
      ...prev,
      page: 1,
      username: usernameInput.trim(),
      nickname: nicknameInput.trim(),
      status: statusInput,
    }));
  };

  const handleResetFilters = () => {
    setUsernameInput('');
    setNicknameInput('');
    setStatusInput('');
    setQuery({
      page: 1,
      page_size: 20,
      username: '',
      nickname: '',
      status: '',
      sort_by: 'id',
      sort_dir: 'desc',
    });
  };

  const total = usersQuery.data?.total ?? 0;
  const pageSize = usersQuery.data?.page_size ?? query.page_size;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const items = usersQuery.data?.items ?? [];

  const getConfirmMeta = (action: PendingConfirmAction | null) => {
    if (!action) {
      return { title: '', description: '', confirmLabel: '确认', destructive: false };
    }
    if (action.type === 'delete') {
      return {
        title: '确认删除管理员',
        description: `将永久删除管理员「${action.user.username}」并立即吊销其全部在线会话，此操作不可恢复。`,
        confirmLabel: '确认删除',
        destructive: true,
      };
    }
    if (action.type === 'kick') {
      return {
        title: '确认强制下线',
        description: `将立即吊销管理员「${action.user.username}」在所有设备上的登录会话。`,
        confirmLabel: '确认下线',
        destructive: false,
      };
    }
    return {
      title: action.nextStatus === 0 ? '确认禁用管理员' : '确认启用管理员',
      description:
        action.nextStatus === 0
          ? `禁用「${action.user.username}」后，该账号将无法登录且所有活跃会话立即失效。`
          : `启用「${action.user.username}」后，该账号可重新登录后台。`,
      confirmLabel: action.nextStatus === 0 ? '确认禁用' : '确认启用',
      destructive: action.nextStatus === 0,
    };
  };

  const confirmMeta = getConfirmMeta(confirmAction);

  const executeConfirmAction = async () => {
    if (!confirmAction) {
      return;
    }
    if (confirmAction.type === 'delete') {
      await deleteSystemUser(confirmAction.user.id);
    } else if (confirmAction.type === 'kick') {
      await kickSystemUser(confirmAction.user.id);
    } else {
      await updateSystemUser(confirmAction.user.id, {
        nickname: confirmAction.user.nickname,
        status: confirmAction.nextStatus,
        email: confirmAction.user.email,
        phone: confirmAction.user.phone,
        remark: confirmAction.user.remark,
      });
    }
    invalidateUsers();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>管理员管理</CardTitle>
            <CardDescription>管理系统管理员账号、启用状态与在线会话安全。</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void usersQuery.refetch()}
              disabled={usersQuery.isFetching}
            >
              <RefreshCw className="mr-1 h-4 w-4" aria-hidden="true" />
              刷新
            </Button>
            <PermissionGuard code="system:user:create">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setEditingUser(null);
                  setFormOpen(true);
                }}
              >
                <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
                新建管理员
              </Button>
            </PermissionGuard>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <form
            className="grid grid-cols-1 gap-3 md:grid-cols-6"
            onSubmit={(e) => {
              e.preventDefault();
              handleSearch();
            }}
          >
            <Input
              aria-label="按用户名筛选"
              placeholder="用户名"
              value={usernameInput}
              onChange={(e) => setUsernameInput(e.target.value)}
            />
            <Input
              aria-label="按昵称筛选"
              placeholder="昵称"
              value={nicknameInput}
              onChange={(e) => setNicknameInput(e.target.value)}
            />
            <Select
              aria-label="按状态筛选"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value as '' | '0' | '1')}
            >
              <option value="">全部状态</option>
              <option value="1">启用</option>
              <option value="0">禁用</option>
            </Select>
            <Select
              aria-label="排序字段"
              value={query.sort_by ?? 'id'}
              onChange={(e) =>
                setQuery((prev) => ({
                  ...prev,
                  page: 1,
                  sort_by: e.target.value as UserSortField,
                }))
              }
            >
              <option value="id">按 ID 排序</option>
              <option value="username">按用户名排序</option>
              <option value="status">按状态排序</option>
              <option value="last_login_at">按最近登录排序</option>
              <option value="created_at">按创建时间排序</option>
            </Select>
            <Select
              aria-label="排序方向"
              value={query.sort_dir ?? 'desc'}
              onChange={(e) =>
                setQuery((prev) => ({
                  ...prev,
                  page: 1,
                  sort_dir: e.target.value as SortDirection,
                }))
              }
            >
              <option value="desc">降序</option>
              <option value="asc">升序</option>
            </Select>
            <div className="flex gap-2">
              <Button type="submit" size="sm" className="flex-1">
                <Search className="mr-1 h-4 w-4" aria-hidden="true" />
                搜索
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleResetFilters}>
                重置
              </Button>
            </div>
          </form>

          {usersQuery.isPending ? (
            <LoadingView label="正在加载管理员列表..." />
          ) : usersQuery.isError ? (
            <ErrorView
              title="加载管理员列表失败"
              message={
                usersQuery.error instanceof Error
                  ? usersQuery.error.message
                  : '请求失败，请稍后重试。'
              }
              requestId={usersQuery.error instanceof ApiError ? usersQuery.error.requestId : null}
              onRetry={() => void usersQuery.refetch()}
            />
          ) : items.length === 0 ? (
            <EmptyView title="暂无管理员数据" description="当前筛选条件下没有匹配的管理员账号。" />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>ID</TableHead>
                    <TableHead>用户名</TableHead>
                    <TableHead>昵称</TableHead>
                    <TableHead>联系方式</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>最近登录</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((record) => (
                    <TableRow key={String(record.id)}>
                      <TableCell className="font-mono text-xs">{String(record.id)}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{record.username}</span>
                          {record.is_super_admin ? <Badge variant="secondary">超管</Badge> : null}
                        </div>
                      </TableCell>
                      <TableCell>{record.nickname}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        <div>{record.email ?? '-'}</div>
                        <div>{record.phone ?? '-'}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={record.status === 1 ? 'default' : 'destructive'}>
                          {record.status === 1 ? '启用' : '禁用'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        <div>{record.last_login_at ?? '从未登录'}</div>
                        {record.last_login_ip ? <div>{record.last_login_ip}</div> : null}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <PermissionGuard code="system:user:update">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingUser(record);
                                setFormOpen(true);
                              }}
                            >
                              编辑
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setConfirmAction({
                                  type: 'toggle-status',
                                  user: record,
                                  nextStatus: record.status === 1 ? 0 : 1,
                                })
                              }
                            >
                              {record.status === 1 ? '禁用' : '启用'}
                            </Button>
                          </PermissionGuard>
                          <PermissionGuard code="system:user:reset-password">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setResetTarget(record)}
                            >
                              重置密码
                            </Button>
                          </PermissionGuard>
                          <PermissionGuard code="system:user:kick">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setConfirmAction({ type: 'kick', user: record })}
                            >
                              强制下线
                            </Button>
                          </PermissionGuard>
                          <PermissionGuard code="system:user:delete">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setConfirmAction({ type: 'delete', user: record })}
                            >
                              删除
                            </Button>
                          </PermissionGuard>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <div className="flex items-center justify-between text-sm text-muted-foreground">
                <span>
                  共 {total} 条记录，第 {query.page} / {totalPages} 页
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={query.page <= 1}
                    onClick={() => setQuery((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }))}
                  >
                    上一页
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={query.page >= totalPages}
                    onClick={() =>
                      setQuery((prev) => ({ ...prev, page: Math.min(totalPages, prev.page + 1) }))
                    }
                  >
                    下一页
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <UserFormDialog
        open={formOpen}
        editingUser={editingUser}
        onOpenChange={(nextOpen) => {
          setFormOpen(nextOpen);
          if (!nextOpen) {
            setEditingUser(null);
          }
        }}
        onSaved={invalidateUsers}
      />

      <ResetPasswordDialog
        targetUser={resetTarget}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setResetTarget(null);
          }
        }}
        onSuccess={invalidateUsers}
      />

      <ConfirmActionDialog
        open={confirmAction !== null}
        title={confirmMeta.title}
        description={confirmMeta.description}
        confirmLabel={confirmMeta.confirmLabel}
        destructive={confirmMeta.destructive}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setConfirmAction(null);
          }
        }}
        onConfirm={executeConfirmAction}
      />
    </div>
  );
}
