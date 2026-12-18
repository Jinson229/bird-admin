import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { ClearableTextarea } from '@/common/components/ClearableTextarea';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { ApiError } from '@/common/http/errors';
import { useSubmitLock } from '@/common/navigation/TabsProvider';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { createSystemUser, updateSystemUser } from '../api/users';
import {
  createUserFormSchema,
  emptyStringToNull,
  flattenDeptTreeOptions,
  updateUserFormSchema,
  type CreateUserFormValues,
  type CreateUserPayload,
  type DeptOptionNode,
  type RoleOptionRecord,
  type SystemUserRecord,
  type UpdateUserFormValues,
  type UpdateUserPayload,
} from '../types';

const CREATE_USER_MUTATION_KEY = ['system', 'users', 'create'] as const;
const UPDATE_USER_MUTATION_KEY = ['system', 'users', 'update'] as const;

const NO_DEPT_VALUE = 'none';

const USER_STATUS_ITEMS: Record<'1' | '0', string> = {
  '1': '启用',
  '0': '禁用',
};

export interface UserFormDialogProps {
  open: boolean;
  editingUser: SystemUserRecord | null;
  deptOptions?: readonly DeptOptionNode[];
  roleOptions?: readonly RoleOptionRecord[];
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

interface RoleCheckboxOption {
  id: string;
  label: string;
}

function RoleCheckboxList({
  options,
  selectedIds,
  onChange,
  disabled,
  idPrefix,
}: {
  options: readonly RoleCheckboxOption[];
  selectedIds: readonly string[];
  onChange: (nextIds: string[]) => void;
  disabled: boolean;
  idPrefix: string;
}) {
  const selectedSet = new Set(selectedIds);
  if (options.length === 0) {
    return (
      <div className="rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
        暂无可选角色
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label="分配角色"
      className="grid max-h-36 grid-cols-1 gap-2 overflow-y-auto rounded-md border p-2.5 sm:grid-cols-2"
    >
      {options.map((opt) => {
        const cbId = `${idPrefix}-role-${opt.id}`;
        const checked = selectedSet.has(opt.id);
        return (
          <div key={opt.id} className="flex items-center gap-2 text-sm">
            <Checkbox
              id={cbId}
              checked={checked}
              disabled={disabled}
              onCheckedChange={(val) => {
                const next = new Set(selectedIds);
                if (val) {
                  next.add(opt.id);
                } else {
                  next.delete(opt.id);
                }
                onChange(Array.from(next));
              }}
            />
            <Label htmlFor={cbId} className="cursor-pointer truncate font-normal">
              {opt.label}
            </Label>
          </div>
        );
      })}
    </div>
  );
}

function CreateUserForm({
  deptOptions,
  roleOptions,
  isPending,
  onSubmitPayload,
  onClose,
  onSaved,
}: {
  deptOptions: readonly DeptOptionNode[];
  roleOptions: readonly RoleOptionRecord[];
  isPending: boolean;
  onSubmitPayload: (payload: CreateUserPayload) => Promise<SystemUserRecord | undefined>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);

  const flatDepts = useMemo(() => flattenDeptTreeOptions(deptOptions), [deptOptions]);
  const deptItemsMap = useMemo(() => {
    const map: Record<string, string> = { [NO_DEPT_VALUE]: '无所属部门' };
    for (const opt of flatDepts) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [flatDepts]);

  const roleCheckboxOptions = useMemo<RoleCheckboxOption[]>(
    () => roleOptions.map((r) => ({ id: String(r.id), label: `${r.name} (${r.code})` })),
    [roleOptions]
  );

  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CreateUserFormValues>({
    resolver: zodResolver(createUserFormSchema),
    defaultValues: {
      username: '',
      password: '',
      nickname: '',
      dept_id: NO_DEPT_VALUE,
      role_ids: [],
      email: '',
      phone: '',
      remark: '',
      status: '1',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const payload: CreateUserPayload = {
        username: values.username.trim(),
        password: values.password,
        nickname: values.nickname.trim(),
        dept_id: values.dept_id === NO_DEPT_VALUE ? null : values.dept_id.trim(),
        email: emptyStringToNull(values.email),
        phone: emptyStringToNull(values.phone),
        remark: values.remark.trim(),
        status: Number(values.status),
      };
      if (values.role_ids.length > 0) {
        payload.role_ids = values.role_ids;
      }
      const created = await onSubmitPayload(payload);
      if (!created) {
        return;
      }
      notify.success('管理员创建成功');
      onSaved();
      onClose();
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        setFormError(err.message || '创建管理员失败');
        return;
      }
      setFormError('网络异常，请稍后重试。');
    }
  });

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
      <FieldGroup className="gap-3.5">
        {formError ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}

        <Field data-invalid={Boolean(errors.username) || undefined}>
          <FieldLabel htmlFor="user-create-username">用户名</FieldLabel>
          <ClearableInput
            id="user-create-username"
            clearLabel="清除用户名"
            aria-invalid={Boolean(errors.username)}
            disabled={isPending}
            {...register('username')}
          />
          <FieldError errors={[errors.username]} />
        </Field>

        <Field data-invalid={Boolean(errors.password) || undefined}>
          <FieldLabel htmlFor="user-create-password">初始密码</FieldLabel>
          <ClearableInput
            id="user-create-password"
            type="password"
            clearLabel="清除初始密码"
            aria-invalid={Boolean(errors.password)}
            disabled={isPending}
            {...register('password')}
          />
          <FieldError errors={[errors.password]} />
        </Field>

        <Field data-invalid={Boolean(errors.nickname) || undefined}>
          <FieldLabel htmlFor="user-create-nickname">昵称</FieldLabel>
          <ClearableInput
            id="user-create-nickname"
            clearLabel="清除昵称"
            aria-invalid={Boolean(errors.nickname)}
            disabled={isPending}
            {...register('nickname')}
          />
          <FieldError errors={[errors.nickname]} />
        </Field>

        <Field data-invalid={Boolean(errors.dept_id) || undefined}>
          <FieldLabel htmlFor="user-create-dept">所属部门（可选）</FieldLabel>
          <Controller
            control={control}
            name="dept_id"
            render={({ field }) => (
              <ClearableSelect
                className="w-full"
                hasValue={field.value !== NO_DEPT_VALUE}
                disabled={isPending}
                clearLabel="清除所属部门"
                onClear={() => field.onChange(NO_DEPT_VALUE)}
              >
                <Select
                  items={deptItemsMap}
                  value={field.value}
                  onValueChange={(val) => {
                    if (typeof val === 'string') {
                      field.onChange(val);
                    }
                  }}
                  disabled={isPending}
                >
                  <SelectTrigger id="user-create-dept" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_DEPT_VALUE}>无所属部门</SelectItem>
                    {flatDepts.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ClearableSelect>
            )}
          />
          <FieldError errors={[errors.dept_id]} />
        </Field>

        <Field data-invalid={Boolean(errors.role_ids) || undefined}>
          <FieldLabel>分配角色（可选）</FieldLabel>
          <Controller
            control={control}
            name="role_ids"
            render={({ field }) => (
              <RoleCheckboxList
                idPrefix="user-create"
                options={roleCheckboxOptions}
                selectedIds={field.value}
                onChange={(ids) => field.onChange(ids)}
                disabled={isPending}
              />
            )}
          />
          <FieldError errors={[errors.role_ids]} />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.email) || undefined}>
            <FieldLabel htmlFor="user-create-email">邮箱（可选）</FieldLabel>
            <ClearableInput
              id="user-create-email"
              clearLabel="清除邮箱"
              aria-invalid={Boolean(errors.email)}
              disabled={isPending}
              {...register('email')}
            />
            <FieldError errors={[errors.email]} />
          </Field>

          <Field data-invalid={Boolean(errors.phone) || undefined}>
            <FieldLabel htmlFor="user-create-phone">联系电话（可选）</FieldLabel>
            <ClearableInput
              id="user-create-phone"
              clearLabel="清除联系电话"
              aria-invalid={Boolean(errors.phone)}
              disabled={isPending}
              {...register('phone')}
            />
            <FieldError errors={[errors.phone]} />
          </Field>
        </div>

        <Field data-invalid={Boolean(errors.status) || undefined}>
          <FieldLabel htmlFor="user-create-status">账号状态</FieldLabel>
          <Controller
            control={control}
            name="status"
            render={({ field }) => (
              <Select
                items={USER_STATUS_ITEMS}
                value={field.value}
                onValueChange={(val) => {
                  if (val === '0' || val === '1') {
                    field.onChange(val);
                  }
                }}
                disabled={isPending}
              >
                <SelectTrigger id="user-create-status" className="w-full">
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

        <Field data-invalid={Boolean(errors.remark) || undefined}>
          <FieldLabel htmlFor="user-create-remark">备注</FieldLabel>
          <ClearableTextarea
            id="user-create-remark"
            clearLabel="清除备注"
            aria-invalid={Boolean(errors.remark)}
            disabled={isPending}
            {...register('remark')}
          />
          <FieldError errors={[errors.remark]} />
        </Field>
      </FieldGroup>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Spinner aria-hidden="true" />
              创建中...
            </>
          ) : (
            '确认创建'
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

function UpdateUserForm({
  editingUser,
  deptOptions,
  roleOptions,
  isPending,
  onSubmitPayload,
  onClose,
  onSaved,
}: {
  editingUser: SystemUserRecord;
  deptOptions: readonly DeptOptionNode[];
  roleOptions: readonly RoleOptionRecord[];
  isPending: boolean;
  onSubmitPayload: (
    id: number | string,
    payload: UpdateUserPayload
  ) => Promise<SystemUserRecord | undefined>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);

  const flatDepts = useMemo(() => flattenDeptTreeOptions(deptOptions), [deptOptions]);
  const initialDeptId = editingUser.dept_id !== null ? String(editingUser.dept_id) : NO_DEPT_VALUE;
  const hasDisabledOriginalDept = useMemo(() => {
    if (initialDeptId === NO_DEPT_VALUE) {
      return false;
    }
    return !flatDepts.some((opt) => opt.id === initialDeptId);
  }, [flatDepts, initialDeptId]);

  const disabledOriginalLabel = `${editingUser.dept_name ?? `部门 #${initialDeptId}`} (已禁用)`;

  const deptItemsMap = useMemo(() => {
    const map: Record<string, string> = { [NO_DEPT_VALUE]: '无所属部门' };
    if (hasDisabledOriginalDept) {
      map[initialDeptId] = disabledOriginalLabel;
    }
    for (const opt of flatDepts) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [flatDepts, hasDisabledOriginalDept, initialDeptId, disabledOriginalLabel]);

  const initialRoleIds = useMemo(() => {
    if (Array.isArray(editingUser.role_ids)) {
      return editingUser.role_ids.map((id) => String(id));
    }
    if (Array.isArray(editingUser.roles)) {
      return editingUser.roles.map((r) => String(r.id));
    }
    return [];
  }, [editingUser.role_ids, editingUser.roles]);

  // 合并启用态角色与目标用户原绑定的已禁用角色，允许运维不改动原角色即可保存其他资料
  const roleCheckboxOptions = useMemo<RoleCheckboxOption[]>(() => {
    const enabledMap = new Map<string, RoleCheckboxOption>();
    for (const r of roleOptions) {
      enabledMap.set(String(r.id), { id: String(r.id), label: `${r.name} (${r.code})` });
    }
    const list = Array.from(enabledMap.values());
    for (const bound of editingUser.roles ?? []) {
      const id = String(bound.id);
      if (!enabledMap.has(id)) {
        list.unshift({ id, label: `${bound.name} (${bound.code}) (已禁用)` });
      }
    }
    return list;
  }, [roleOptions, editingUser.roles]);

  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<UpdateUserFormValues>({
    resolver: zodResolver(updateUserFormSchema),
    defaultValues: {
      nickname: editingUser.nickname,
      dept_id: initialDeptId,
      role_ids: initialRoleIds,
      email: editingUser.email ?? '',
      phone: editingUser.phone ?? '',
      remark: editingUser.remark ?? '',
      status: editingUser.status === 1 ? '1' : '0',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const initialSorted = [...initialRoleIds].sort().join(',');
      const nextSorted = [...values.role_ids].sort().join(',');
      const payload: UpdateUserPayload = {
        nickname: values.nickname.trim(),
        status: Number(values.status),
        dept_id: values.dept_id === NO_DEPT_VALUE ? null : values.dept_id.trim(),
        email: emptyStringToNull(values.email),
        phone: emptyStringToNull(values.phone),
        remark: values.remark.trim(),
      };
      // 仅当角色勾选集合发生变化时显式提交 role_ids（未变动时不触碰自身/禁用角色防越权校验）
      if (initialSorted !== nextSorted) {
        payload.role_ids = values.role_ids;
      }
      const updated = await onSubmitPayload(editingUser.id, payload);
      if (!updated) {
        return;
      }
      notify.success('管理员信息已更新');
      onSaved();
      onClose();
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        setFormError(err.message || '保存失败');
        return;
      }
      setFormError('网络异常，请稍后重试。');
    }
  });

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="space-y-4" noValidate>
      <FieldGroup className="gap-3.5">
        {formError ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}

        <Field>
          <FieldLabel htmlFor="user-edit-username">用户名</FieldLabel>
          <Input id="user-edit-username" value={editingUser.username} disabled readOnly />
        </Field>

        <Field data-invalid={Boolean(errors.nickname) || undefined}>
          <FieldLabel htmlFor="user-edit-nickname">昵称</FieldLabel>
          <ClearableInput
            id="user-edit-nickname"
            clearLabel="清除昵称"
            aria-invalid={Boolean(errors.nickname)}
            disabled={isPending}
            {...register('nickname')}
          />
          <FieldError errors={[errors.nickname]} />
        </Field>

        <Field data-invalid={Boolean(errors.dept_id) || undefined}>
          <FieldLabel htmlFor="user-edit-dept">所属部门（可选）</FieldLabel>
          <Controller
            control={control}
            name="dept_id"
            render={({ field }) => (
              <ClearableSelect
                className="w-full"
                hasValue={field.value !== NO_DEPT_VALUE}
                disabled={isPending}
                clearLabel="清除所属部门"
                onClear={() => field.onChange(NO_DEPT_VALUE)}
              >
                <Select
                  items={deptItemsMap}
                  value={field.value}
                  onValueChange={(val) => {
                    if (typeof val === 'string') {
                      field.onChange(val);
                    }
                  }}
                  disabled={isPending}
                >
                  <SelectTrigger id="user-edit-dept" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_DEPT_VALUE}>无所属部门</SelectItem>
                    {hasDisabledOriginalDept ? (
                      <SelectItem value={initialDeptId}>{disabledOriginalLabel}</SelectItem>
                    ) : null}
                    {flatDepts.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ClearableSelect>
            )}
          />
          <FieldError errors={[errors.dept_id]} />
        </Field>

        <Field data-invalid={Boolean(errors.role_ids) || undefined}>
          <FieldLabel>分配角色（可选）</FieldLabel>
          <Controller
            control={control}
            name="role_ids"
            render={({ field }) => (
              <RoleCheckboxList
                idPrefix="user-edit"
                options={roleCheckboxOptions}
                selectedIds={field.value}
                onChange={(ids) => field.onChange(ids)}
                disabled={isPending}
              />
            )}
          />
          <FieldError errors={[errors.role_ids]} />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.email) || undefined}>
            <FieldLabel htmlFor="user-edit-email">邮箱（可选）</FieldLabel>
            <ClearableInput
              id="user-edit-email"
              clearLabel="清除邮箱"
              aria-invalid={Boolean(errors.email)}
              disabled={isPending}
              {...register('email')}
            />
            <FieldError errors={[errors.email]} />
          </Field>

          <Field data-invalid={Boolean(errors.phone) || undefined}>
            <FieldLabel htmlFor="user-edit-phone">联系电话（可选）</FieldLabel>
            <ClearableInput
              id="user-edit-phone"
              clearLabel="清除联系电话"
              aria-invalid={Boolean(errors.phone)}
              disabled={isPending}
              {...register('phone')}
            />
            <FieldError errors={[errors.phone]} />
          </Field>
        </div>

        <Field data-invalid={Boolean(errors.status) || undefined}>
          <FieldLabel htmlFor="user-edit-status">账号状态</FieldLabel>
          <Controller
            control={control}
            name="status"
            render={({ field }) => (
              <Select
                items={USER_STATUS_ITEMS}
                value={field.value}
                onValueChange={(val) => {
                  if (val === '0' || val === '1') {
                    field.onChange(val);
                  }
                }}
                disabled={isPending}
              >
                <SelectTrigger id="user-edit-status" className="w-full">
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

        <Field data-invalid={Boolean(errors.remark) || undefined}>
          <FieldLabel htmlFor="user-edit-remark">备注</FieldLabel>
          <ClearableTextarea
            id="user-edit-remark"
            clearLabel="清除备注"
            aria-invalid={Boolean(errors.remark)}
            disabled={isPending}
            {...register('remark')}
          />
          <FieldError errors={[errors.remark]} />
        </Field>
      </FieldGroup>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Spinner aria-hidden="true" />
              保存中...
            </>
          ) : (
            '保存修改'
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * 管理员新建与编辑对话框：
 * 将 TanStack Query useMutation 提升至对话框外层并在提交期间锁定全部关闭入口，
 * 支持选择启用态部门、清空部门归属以及保留已禁用原部门保存其他资料。
 */
export function UserFormDialog({
  open,
  editingUser,
  deptOptions = [],
  roleOptions = [],
  onOpenChange,
  onSaved,
}: UserFormDialogProps) {
  const queryClient = useQueryClient();

  const createMutation = useMutation({
    mutationKey: CREATE_USER_MUTATION_KEY,
    mutationFn: (payload: CreateUserPayload) => createSystemUser(payload),
  });

  const updateMutation = useMutation({
    mutationKey: UPDATE_USER_MUTATION_KEY,
    mutationFn: ({ id, payload }: { id: number | string; payload: UpdateUserPayload }) =>
      updateSystemUser(id, payload),
  });

  const isPending = createMutation.isPending || updateMutation.isPending;
  useSubmitLock(isPending, 'user-form');

  const handleCreate = async (payload: CreateUserPayload) => {
    if (isPending || queryClient.isMutating({ mutationKey: CREATE_USER_MUTATION_KEY }) > 0) {
      return undefined;
    }
    return createMutation.mutateAsync(payload);
  };

  const handleUpdate = async (id: number | string, payload: UpdateUserPayload) => {
    if (isPending || queryClient.isMutating({ mutationKey: UPDATE_USER_MUTATION_KEY }) > 0) {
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
      <DialogContent showCloseButton={!isPending} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editingUser ? '编辑管理员' : '新建管理员'}</DialogTitle>
        </DialogHeader>

        {open ? (
          editingUser ? (
            <UpdateUserForm
              key={`edit-${editingUser.id}`}
              editingUser={editingUser}
              deptOptions={deptOptions}
              roleOptions={roleOptions}
              isPending={isPending}
              onSubmitPayload={handleUpdate}
              onClose={() => onOpenChange(false)}
              onSaved={onSaved}
            />
          ) : (
            <CreateUserForm
              key="create-user"
              deptOptions={deptOptions}
              roleOptions={roleOptions}
              isPending={isPending}
              onSubmitPayload={handleCreate}
              onClose={() => onOpenChange(false)}
              onSaved={onSaved}
            />
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
