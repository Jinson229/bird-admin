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
import { createSystemDept, updateSystemDept } from '../api/depts';
import {
  collectSelfAndDescendantIds,
  deptFormSchema,
  flattenDeptTreeOptions,
  type DeptFormValues,
  type DeptTreeNode,
  type SaveDeptPayload,
} from '../types';

const CREATE_DEPT_MUTATION_KEY = ['system', 'depts', 'create'] as const;
const UPDATE_DEPT_MUTATION_KEY = ['system', 'depts', 'update'] as const;

const ROOT_PARENT_VALUE = 'root';

const DEPT_STATUS_ITEMS: Record<'1' | '0', string> = {
  '1': '启用',
  '0': '禁用',
};

export interface DeptFormDialogProps {
  open: boolean;
  editingDept: DeptTreeNode | null;
  defaultParentId?: string | null;
  deptTree: readonly DeptTreeNode[];
  onOpenChange: (open: boolean) => void;
  onSaved: (savedDept: DeptTreeNode) => void;
}

function DeptFormBody({
  editingDept,
  defaultParentId,
  deptTree,
  isPending,
  onSubmitPayload,
  onClose,
  onSaved,
}: {
  editingDept: DeptTreeNode | null;
  defaultParentId?: string | null;
  deptTree: readonly DeptTreeNode[];
  isPending: boolean;
  onSubmitPayload: (payload: SaveDeptPayload) => Promise<DeptTreeNode | undefined>;
  onClose: () => void;
  onSaved: (savedDept: DeptTreeNode) => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);

  const disabledIds = useMemo(() => {
    if (!editingDept) {
      return undefined;
    }
    return collectSelfAndDescendantIds(deptTree, String(editingDept.id));
  }, [deptTree, editingDept]);

  const parentOptions = useMemo(
    () => flattenDeptTreeOptions(deptTree, disabledIds),
    [deptTree, disabledIds]
  );

  const parentItemsMap = useMemo(() => {
    const map: Record<string, string> = { [ROOT_PARENT_VALUE]: '无（作为根部门）' };
    for (const opt of parentOptions) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [parentOptions]);

  const initialParentValue = editingDept
    ? editingDept.parent_id !== null
      ? String(editingDept.parent_id)
      : ROOT_PARENT_VALUE
    : defaultParentId && defaultParentId !== ''
      ? defaultParentId
      : ROOT_PARENT_VALUE;

  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<DeptFormValues>({
    resolver: zodResolver(deptFormSchema),
    defaultValues: {
      name: editingDept?.name ?? '',
      parent_id: initialParentValue,
      sort: String(editingDept?.sort ?? 0),
      status: editingDept?.status === 0 ? '0' : '1',
      remark: editingDept?.remark ?? '',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    const payload: SaveDeptPayload = {
      name: values.name.trim(),
      parent_id: values.parent_id === ROOT_PARENT_VALUE ? null : values.parent_id.trim(),
      sort: Number(values.sort.trim()),
      status: Number(values.status),
      remark: values.remark.trim(),
    };

    try {
      const saved = await onSubmitPayload(payload);
      if (!saved) {
        return;
      }
      notify.success(editingDept ? '部门信息已更新' : '部门创建成功');
      onSaved(saved);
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

        <Field data-invalid={Boolean(errors.parent_id) || undefined}>
          <FieldLabel htmlFor="dept-form-parent">上级部门</FieldLabel>
          <Controller
            control={control}
            name="parent_id"
            render={({ field }) => (
              <ClearableSelect
                className="w-full"
                hasValue={field.value !== ROOT_PARENT_VALUE}
                disabled={isPending}
                clearLabel="清除上级部门"
                onClear={() => field.onChange(ROOT_PARENT_VALUE)}
              >
                <Select
                  items={parentItemsMap}
                  value={field.value}
                  onValueChange={(val) => {
                    if (typeof val === 'string') {
                      field.onChange(val);
                    }
                  }}
                  disabled={isPending}
                >
                  <SelectTrigger id="dept-form-parent" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ROOT_PARENT_VALUE}>无（作为根部门）</SelectItem>
                    {parentOptions.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id} disabled={opt.disabled}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ClearableSelect>
            )}
          />
          <FieldError errors={[errors.parent_id]} />
        </Field>

        <Field data-invalid={Boolean(errors.name) || undefined}>
          <FieldLabel htmlFor="dept-form-name">部门名称</FieldLabel>
          <ClearableInput
            id="dept-form-name"
            placeholder="例如：研发中心"
            clearLabel="清除部门名称"
            aria-invalid={Boolean(errors.name)}
            disabled={isPending}
            {...register('name')}
          />
          <FieldError errors={[errors.name]} />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.sort) || undefined}>
            <FieldLabel htmlFor="dept-form-sort">排序号</FieldLabel>
            <Input
              id="dept-form-sort"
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
            <FieldLabel htmlFor="dept-form-status">状态</FieldLabel>
            <Controller
              control={control}
              name="status"
              render={({ field }) => (
                <Select
                  items={DEPT_STATUS_ITEMS}
                  value={field.value}
                  onValueChange={(val) => {
                    if (val === '0' || val === '1') {
                      field.onChange(val);
                    }
                  }}
                  disabled={isPending}
                >
                  <SelectTrigger id="dept-form-status" className="w-full">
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

        <Field data-invalid={Boolean(errors.remark) || undefined}>
          <FieldLabel htmlFor="dept-form-remark">备注</FieldLabel>
          <ClearableTextarea
            id="dept-form-remark"
            placeholder="可选，不超过 255 字符"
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
              提交中...
            </>
          ) : editingDept ? (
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
 * 部门新建与编辑弹窗：外层持有 useMutation 防重提交并锁定提交期间全部关闭入口，
 * 编辑时自动禁用自身及全部子孙节点以防止误选成环。
 */
export function DeptFormDialog({
  open,
  editingDept,
  defaultParentId,
  deptTree,
  onOpenChange,
  onSaved,
}: DeptFormDialogProps) {
  const queryClient = useQueryClient();

  const createMutation = useMutation({
    mutationKey: CREATE_DEPT_MUTATION_KEY,
    mutationFn: (payload: SaveDeptPayload) => createSystemDept(payload),
  });

  const updateMutation = useMutation({
    mutationKey: UPDATE_DEPT_MUTATION_KEY,
    mutationFn: ({ id, payload }: { id: number | string; payload: SaveDeptPayload }) =>
      updateSystemDept(id, payload),
  });

  const isPending = createMutation.isPending || updateMutation.isPending;
  useSubmitLock(isPending, 'dept-form');

  const handleSubmitPayload = async (payload: SaveDeptPayload): Promise<DeptTreeNode | undefined> => {
    if (editingDept) {
      if (isPending || queryClient.isMutating({ mutationKey: UPDATE_DEPT_MUTATION_KEY }) > 0) {
        return undefined;
      }
      return updateMutation.mutateAsync({ id: editingDept.id, payload });
    }

    if (isPending || queryClient.isMutating({ mutationKey: CREATE_DEPT_MUTATION_KEY }) > 0) {
      return undefined;
    }
    return createMutation.mutateAsync(payload);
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
          <DialogTitle>{editingDept ? '编辑部门' : '新建部门'}</DialogTitle>
        </DialogHeader>

        {open ? (
          <DeptFormBody
            key={editingDept ? `edit-dept-${editingDept.id}` : `create-dept-${defaultParentId ?? 'root'}`}
            editingDept={editingDept}
            defaultParentId={defaultParentId}
            deptTree={deptTree}
            isPending={isPending}
            onSubmitPayload={handleSubmitPayload}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
