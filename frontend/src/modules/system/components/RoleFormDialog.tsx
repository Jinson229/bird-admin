import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableTextarea } from '@/common/components/ClearableTextarea';
import { ErrorView, LoadingView } from '@/common/components/StateViews';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { ApiError } from '@/common/http/errors';
import { useSubmitLock } from '@/common/navigation/TabsProvider';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { createSystemRole, getSystemRole, updateSystemRole } from '../api/roles';
import {
  DATA_SCOPE_LABELS,
  roleFormSchema,
  type CreateRolePayload,
  type DataScopeValue,
  type DeptOptionNode,
  type RoleGrantMenuNode,
  type RoleDetailRecord,
  type RoleFormValues,
  type RoleRecord,
  type UpdateRolePayload,
} from '../types';
import { TreeCheckboxPicker, type TreeCheckboxNode } from './TreeCheckboxPicker';

const CREATE_ROLE_MUTATION_KEY = ['system', 'roles', 'create'] as const;
const UPDATE_ROLE_MUTATION_KEY = ['system', 'roles', 'update'] as const;

const ROLE_STATUS_ITEMS: Record<'1' | '0', string> = {
  '1': '启用',
  '0': '禁用',
};

function mapMenusToCheckboxNodes(menus: readonly RoleGrantMenuNode[]): TreeCheckboxNode[] {
  return menus.map((menu) => ({
    id: String(menu.id),
    label: menu.title,
    meta: menu.permission_code ?? menu.route_path,
    selectable: menu.selectable,
    children: mapMenusToCheckboxNodes(menu.children),
  }));
}

function mapDeptsToCheckboxNodes(depts: readonly DeptOptionNode[]): TreeCheckboxNode[] {
  return depts.map((dept) => ({
    id: String(dept.id),
    label: dept.name,
    children: mapDeptsToCheckboxNodes(dept.children),
  }));
}

export interface RoleFormDialogProps {
  open: boolean;
  editingRole: RoleRecord | null;
  menuTree: readonly RoleGrantMenuNode[];
  deptOptions: readonly DeptOptionNode[];
  optionsLoading?: boolean;
  optionsError?: Error | null;
  onRetryOptions?: () => void;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

function RoleFormBody({
  editingDetail,
  menuNodes,
  deptNodes,
  isPending,
  onCreate,
  onUpdate,
  onClose,
  onSaved,
}: {
  editingDetail: RoleDetailRecord | null;
  menuNodes: readonly TreeCheckboxNode[];
  deptNodes: readonly TreeCheckboxNode[];
  isPending: boolean;
  onCreate: (payload: CreateRolePayload) => Promise<RoleDetailRecord | undefined>;
  onUpdate: (id: number | string, payload: UpdateRolePayload) => Promise<RoleDetailRecord | undefined>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);

  const initialScope: DataScopeValue = editingDetail
    ? (String(editingDetail.data_scope) as DataScopeValue)
    : '4';

  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<RoleFormValues>({
    resolver: zodResolver(roleFormSchema),
    defaultValues: {
      code: editingDetail?.code ?? '',
      name: editingDetail?.name ?? '',
      data_scope: initialScope,
      sort: String(editingDetail?.sort ?? 0),
      status: editingDetail?.status === 0 ? '0' : '1',
      remark: editingDetail?.remark ?? '',
      menu_ids: editingDetail ? editingDetail.menu_ids.map((id) => String(id)) : [],
      dept_ids: editingDetail ? editingDetail.dept_ids.map((id) => String(id)) : [],
    },
  });

  const currentDataScope = useWatch({ control, name: 'data_scope' });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    const dataScopeNum = Number(values.data_scope);
    const basePayload: UpdateRolePayload = {
      name: values.name.trim(),
      data_scope: dataScopeNum,
      sort: Number(values.sort.trim()),
      status: Number(values.status),
      remark: values.remark.trim(),
      menu_ids: values.menu_ids,
      dept_ids: dataScopeNum === 5 ? values.dept_ids : [],
    };

    try {
      const saved = editingDetail
        ? await onUpdate(editingDetail.id, basePayload)
        : await onCreate({ code: values.code.trim().toLowerCase(), ...basePayload });
      if (!saved) {
        return;
      }
      notify.success(editingDetail ? '角色信息与授权已更新' : '角色创建成功');
      onSaved();
      onClose();
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        setFormError(err.message || '保存角色失败');
        return;
      }
      setFormError('网络异常，请稍后重试。');
    }
  });

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex min-h-0 flex-1 flex-col gap-4" noValidate>
      <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-6 lg:overflow-hidden">
        <FieldGroup className="gap-3.5 lg:min-h-0 lg:overflow-y-auto lg:pr-2">
          {formError ? (
            <Alert variant="destructive">
              <AlertCircle aria-hidden="true" />
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
            <Field data-invalid={Boolean(errors.code) || undefined}>
              <FieldLabel htmlFor="role-form-code">角色编码 (code)</FieldLabel>
              <ClearableInput
                id="role-form-code"
                placeholder="例如：rd_manager"
                clearLabel="清除角色编码"
                aria-invalid={Boolean(errors.code)}
                disabled={isPending || Boolean(editingDetail)}
                readOnly={Boolean(editingDetail)}
                {...register('code')}
              />
              <FieldError errors={[errors.code]} />
            </Field>

            <Field data-invalid={Boolean(errors.name) || undefined}>
              <FieldLabel htmlFor="role-form-name">角色名称</FieldLabel>
              <ClearableInput
                id="role-form-name"
                placeholder="例如：研发主管"
                clearLabel="清除角色名称"
                aria-invalid={Boolean(errors.name)}
                disabled={isPending}
                {...register('name')}
              />
              <FieldError errors={[errors.name]} />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-2">
            <Field className="lg:col-span-2" data-invalid={Boolean(errors.data_scope) || undefined}>
              <FieldLabel htmlFor="role-form-data-scope">数据权限范围</FieldLabel>
              <Controller
                control={control}
                name="data_scope"
                render={({ field }) => (
                  <Select
                    items={DATA_SCOPE_LABELS}
                    value={field.value}
                    onValueChange={(val) => {
                      if (val === '1' || val === '2' || val === '3' || val === '4' || val === '5') {
                        field.onChange(val);
                      }
                    }}
                    disabled={isPending}
                  >
                    <SelectTrigger id="role-form-data-scope" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">全部数据</SelectItem>
                      <SelectItem value="2">本部门及以下</SelectItem>
                      <SelectItem value="3">仅本部门</SelectItem>
                      <SelectItem value="4">仅本人</SelectItem>
                      <SelectItem value="5">自定义部门</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.data_scope]} />
            </Field>

            <Field data-invalid={Boolean(errors.sort) || undefined}>
              <FieldLabel htmlFor="role-form-sort">排序号</FieldLabel>
              <Input
                id="role-form-sort"
                type="number"
                min={0}
                max={99999}
                aria-invalid={Boolean(errors.sort)}
                disabled={isPending}
                {...register('sort')}
              />
              <FieldError errors={[errors.sort]} />
            </Field>

            <Field data-invalid={Boolean(errors.status) || undefined}>
              <FieldLabel htmlFor="role-form-status">状态</FieldLabel>
              <Controller
                control={control}
                name="status"
                render={({ field }) => (
                  <Select
                    items={ROLE_STATUS_ITEMS}
                    value={field.value}
                    onValueChange={(val) => {
                      if (val === '0' || val === '1') {
                        field.onChange(val);
                      }
                    }}
                    disabled={isPending}
                  >
                    <SelectTrigger id="role-form-status" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">启用</SelectItem>
                      <SelectItem value="0">禁用</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.status]} />
            </Field>
          </div>

          {currentDataScope === '5' ? (
            <Field data-invalid={Boolean(errors.dept_ids) || undefined}>
              <FieldLabel>自定义数据权限部门（至少选 1 项）</FieldLabel>
              <Controller
                control={control}
                name="dept_ids"
                render={({ field }) => (
                  <TreeCheckboxPicker
                    ariaLabel="自定义部门树"
                    nodes={deptNodes}
                    selectedIds={field.value}
                    onChange={(ids) => field.onChange(ids)}
                    disabled={isPending}
                    emptyText="暂无可选启用部门。"
                  />
                )}
              />
              <FieldError errors={[errors.dept_ids]} />
            </Field>
          ) : null}

          <Field data-invalid={Boolean(errors.remark) || undefined}>
            <FieldLabel htmlFor="role-form-remark">备注</FieldLabel>
            <ClearableTextarea
              id="role-form-remark"
              placeholder="可选，不超过 255 字符"
              clearLabel="清除备注"
              aria-invalid={Boolean(errors.remark)}
              disabled={isPending}
              {...register('remark')}
            />
            <FieldError errors={[errors.remark]} />
          </Field>
        </FieldGroup>
        <Field className="mt-5 min-h-0 lg:mt-0 lg:h-full" data-invalid={Boolean(errors.menu_ids) || undefined}>
          <FieldLabel>菜单与按钮功能权限</FieldLabel>
          <Controller
            control={control}
            name="menu_ids"
            render={({ field }) => (
              <TreeCheckboxPicker
                ariaLabel="菜单权限树"
                nodes={menuNodes}
                selectedIds={field.value}
                onChange={(ids) => field.onChange(ids)}
                disabled={isPending}
                cascadeChildren
                searchable
                className="lg:flex-1"
                scrollAreaClassName="h-[45dvh] max-h-[32rem] lg:h-auto lg:max-h-none lg:flex-1"
                emptyText="暂无可分配菜单。"
              />
            )}
          />
          <FieldError errors={[errors.menu_ids]} />
        </Field>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Spinner aria-hidden="true" />
              提交中...
            </>
          ) : editingDetail ? (
            '保存修改'
          ) : (
            '确认创建'
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * 角色新建与编辑授权对话框：
 * - 外层持有 useMutation 并在提交期间锁定关闭入口防重复提交；
 * - 编辑态自动拉取角色详情（含已绑定 menu_ids / dept_ids），所有 ID 保持十进制字符串防 64 位精度丢失。
 */
export function RoleFormDialog({
  open,
  editingRole,
  menuTree,
  deptOptions,
  optionsLoading = false,
  optionsError = null,
  onRetryOptions,
  onOpenChange,
  onSaved,
}: RoleFormDialogProps) {
  const queryClient = useQueryClient();

  const detailQuery = useQuery({
    queryKey: ['system', 'roles', 'detail', editingRole?.id ?? null],
    queryFn: ({ signal }) => getSystemRole(editingRole!.id, signal),
    enabled: open && editingRole !== null,
  });

  const menuNodes = useMemo(() => mapMenusToCheckboxNodes(menuTree), [menuTree]);
  const deptNodes = useMemo(() => mapDeptsToCheckboxNodes(deptOptions), [deptOptions]);

  const createMutation = useMutation({
    mutationKey: CREATE_ROLE_MUTATION_KEY,
    mutationFn: (payload: CreateRolePayload) => createSystemRole(payload),
  });

  const updateMutation = useMutation({
    mutationKey: UPDATE_ROLE_MUTATION_KEY,
    mutationFn: ({ id, payload }: { id: number | string; payload: UpdateRolePayload }) =>
      updateSystemRole(id, payload),
  });

  const isPending = createMutation.isPending || updateMutation.isPending;
  useSubmitLock(isPending, 'role-form');

  const handleCreate = async (payload: CreateRolePayload) => {
    if (isPending || queryClient.isMutating({ mutationKey: CREATE_ROLE_MUTATION_KEY }) > 0) {
      return undefined;
    }
    return createMutation.mutateAsync(payload);
  };

  const handleUpdate = async (id: number | string, payload: UpdateRolePayload) => {
    if (isPending || queryClient.isMutating({ mutationKey: UPDATE_ROLE_MUTATION_KEY }) > 0) {
      return undefined;
    }
    return updateMutation.mutateAsync({ id, payload });
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) {
      return;
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal={isPending}>
      <DialogContent showCloseButton={!isPending} className="flex h-[90dvh] max-h-[90dvh] flex-col overflow-hidden sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{editingRole ? '编辑角色与授权' : '新建角色'}</DialogTitle>
        </DialogHeader>

        {!open ? null : optionsError ? (
          <ErrorView title="加载授权选项失败" message={optionsError.message}
            requestId={optionsError instanceof ApiError ? optionsError.requestId : null}
            onRetry={onRetryOptions} />
        ) : optionsLoading ? (
          <LoadingView label="正在加载授权选项..." />
        ) : editingRole ? (
          detailQuery.isPending ? (
            <LoadingView label="正在加载角色授权详情..." />
          ) : detailQuery.isError ? (
            <ErrorView
              title="加载角色详情失败"
              message={detailQuery.error instanceof Error ? detailQuery.error.message : '加载失败'}
              requestId={detailQuery.error instanceof ApiError ? detailQuery.error.requestId : null}
              onRetry={() => void detailQuery.refetch()}
            />
          ) : (
            <RoleFormBody
              key={`edit-role-${editingRole.id}-${String(detailQuery.dataUpdatedAt)}`}
              editingDetail={detailQuery.data}
              menuNodes={menuNodes}
              deptNodes={deptNodes}
              isPending={isPending}
              onCreate={handleCreate}
              onUpdate={handleUpdate}
              onClose={() => onOpenChange(false)}
              onSaved={onSaved}
            />
          )
        ) : (
          <RoleFormBody
            key="create-role"
            editingDetail={null}
            menuNodes={menuNodes}
            deptNodes={deptNodes}
            isPending={isPending}
            onCreate={handleCreate}
            onUpdate={handleUpdate}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
