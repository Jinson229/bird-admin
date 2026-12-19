import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableTextarea } from '@/common/components/ClearableTextarea';
import { ErrorView, LoadingView } from '@/common/components/StateViews';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useRevalidateErrorsOnLocaleChange } from '@/common/forms/useRevalidateErrorsOnLocaleChange';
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
  createRoleFormSchema,
  type CreateRolePayload,
  type DataScopeValue,
  type DeptOptionNode,
  type RoleDetailRecord,
  type RoleFormValues,
  type RoleGrantMenuNode,
  type RoleRecord,
  type UpdateRolePayload,
} from '../types';
import { TreeCheckboxPicker, type TreeCheckboxNode } from './TreeCheckboxPicker';

const CREATE_ROLE_MUTATION_KEY = ['system', 'roles', 'create'] as const;
const UPDATE_ROLE_MUTATION_KEY = ['system', 'roles', 'update'] as const;

function mapMenusToCheckboxNodes(menus: readonly RoleGrantMenuNode[]): TreeCheckboxNode[] {
  return menus.map((menu) => ({
    id: String(menu.id),
    label: menu.display_title ?? menu.title,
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
  /** 当前语言授权菜单或部门选项处于加载态（限定在授权树区域展示且禁止保存，绝不卸载表单实例）。 */
  optionsLoading?: boolean;
  /** 当前语言授权菜单或部门选项加载失败（限定在授权树区域展示错误与重试且禁止保存，绝不卸载表单实例）。 */
  optionsError?: Error | null;
  /** 可选细分：菜单授权树独立加载/错误状态，未传时回退 optionsLoading/optionsError。 */
  menuOptionsLoading?: boolean;
  menuOptionsError?: Error | null;
  deptOptionsLoading?: boolean;
  deptOptionsError?: Error | null;
  onRetryOptions?: () => void;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

function RoleFormBody({
  editingDetail,
  menuNodes,
  deptNodes,
  menuLoading,
  menuError,
  deptLoading,
  deptError,
  onRetryOptions,
  isPending,
  onCreate,
  onUpdate,
  onClose,
  onSaved,
}: {
  editingDetail: RoleDetailRecord | null;
  menuNodes: readonly TreeCheckboxNode[];
  deptNodes: readonly TreeCheckboxNode[];
  menuLoading: boolean;
  menuError: Error | null;
  deptLoading: boolean;
  deptError: Error | null;
  onRetryOptions?: () => void;
  isPending: boolean;
  onCreate: (payload: CreateRolePayload) => Promise<RoleDetailRecord | undefined>;
  onUpdate: (
    id: number | string,
    payload: UpdateRolePayload
  ) => Promise<RoleDetailRecord | undefined>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation(['system', 'common']);
  const [formError, setFormError] = useState<string | null>(null);

  const schema = useMemo(() => createRoleFormSchema((key) => t(`system:${key}`)), [t]);

  const dataScopeItems = useMemo<Record<DataScopeValue, string>>(
    () => ({
      '1': t('system:dataScope.1'),
      '2': t('system:dataScope.2'),
      '3': t('system:dataScope.3'),
      '4': t('system:dataScope.4'),
      '5': t('system:dataScope.5'),
    }),
    [t]
  );

  const roleStatusItems = useMemo<Record<'1' | '0', string>>(
    () => ({
      '1': t('common:status.enabled'),
      '0': t('common:status.disabled'),
    }),
    [t]
  );

  const initialScope: DataScopeValue = editingDetail
    ? (String(editingDetail.data_scope) as DataScopeValue)
    : '4';

  const {
    register,
    control,
    handleSubmit,
    setError,
    trigger,
    formState: { errors },
  } = useForm<RoleFormValues>({
    resolver: zodResolver(schema),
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

  useRevalidateErrorsOnLocaleChange({
    errors,
    trigger,
    disabled: isPending,
  });

  const currentDataScope = useWatch({ control, name: 'data_scope' });
  const optionsBlocked = menuLoading || menuError !== null || deptLoading || deptError !== null;

  const onSubmit = handleSubmit(async (values) => {
    if (optionsBlocked) {
      return;
    }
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
      notify.success(
        editingDetail ? t('system:roles.toasts.updated') : t('system:roles.toasts.created')
      );
      onSaved();
      onClose();
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        setFormError(err.message || t('system:roles.form.saveFailed'));
        return;
      }
      setFormError(t('system:roles.form.networkError'));
    }
  });

  return (
    <form
      onSubmit={(e) => void onSubmit(e)}
      className="flex min-h-0 flex-1 flex-col gap-4"
      noValidate
    >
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
              <FieldLabel htmlFor="role-form-code">{t('system:roles.form.codeLabel')}</FieldLabel>
              <ClearableInput
                id="role-form-code"
                placeholder={t('system:roles.form.codePlaceholder')}
                clearLabel={t('system:roles.form.clearCode')}
                aria-invalid={Boolean(errors.code)}
                disabled={isPending || Boolean(editingDetail)}
                readOnly={Boolean(editingDetail)}
                {...register('code')}
              />
              <FieldError errors={[errors.code]} />
            </Field>

            <Field data-invalid={Boolean(errors.name) || undefined}>
              <FieldLabel htmlFor="role-form-name">{t('system:roles.form.nameLabel')}</FieldLabel>
              <ClearableInput
                id="role-form-name"
                placeholder={t('system:roles.form.namePlaceholder')}
                clearLabel={t('system:roles.form.clearName')}
                aria-invalid={Boolean(errors.name)}
                disabled={isPending}
                {...register('name')}
              />
              <FieldError errors={[errors.name]} />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-2">
            <Field className="lg:col-span-2" data-invalid={Boolean(errors.data_scope) || undefined}>
              <FieldLabel htmlFor="role-form-data-scope">
                {t('system:roles.form.dataScopeLabel')}
              </FieldLabel>
              <Controller
                control={control}
                name="data_scope"
                render={({ field }) => (
                  <Select
                    items={dataScopeItems}
                    value={field.value}
                    onValueChange={(val) => {
                      if (
                        val === '1' ||
                        val === '2' ||
                        val === '3' ||
                        val === '4' ||
                        val === '5'
                      ) {
                        field.onChange(val);
                      }
                    }}
                    disabled={isPending}
                  >
                    <SelectTrigger id="role-form-data-scope" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">{dataScopeItems['1']}</SelectItem>
                      <SelectItem value="2">{dataScopeItems['2']}</SelectItem>
                      <SelectItem value="3">{dataScopeItems['3']}</SelectItem>
                      <SelectItem value="4">{dataScopeItems['4']}</SelectItem>
                      <SelectItem value="5">{dataScopeItems['5']}</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.data_scope]} />
            </Field>

            <Field data-invalid={Boolean(errors.sort) || undefined}>
              <FieldLabel htmlFor="role-form-sort">{t('system:roles.form.sortLabel')}</FieldLabel>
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
              <FieldLabel htmlFor="role-form-status">
                {t('system:roles.form.statusLabel')}
              </FieldLabel>
              <Controller
                control={control}
                name="status"
                render={({ field }) => (
                  <Select
                    items={roleStatusItems}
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
                      <SelectItem value="1">{t('common:status.enabled')}</SelectItem>
                      <SelectItem value="0">{t('common:status.disabled')}</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.status]} />
            </Field>
          </div>

          {currentDataScope === '5' ? (
            <Field data-invalid={Boolean(errors.dept_ids) || undefined}>
              <FieldLabel>{t('system:roles.form.deptGrantLabel')}</FieldLabel>
              {deptError ? (
                <ErrorView
                  title={t('system:roles.form.optionsLoadFailed')}
                  message={deptError.message}
                  requestId={deptError instanceof ApiError ? deptError.requestId : null}
                  onRetry={onRetryOptions}
                />
              ) : deptLoading ? (
                <LoadingView label={t('system:roles.form.optionsLoading')} />
              ) : (
                <Controller
                  control={control}
                  name="dept_ids"
                  render={({ field }) => (
                    <TreeCheckboxPicker
                      ariaLabel={t('system:roles.form.deptGrantAria')}
                      nodes={deptNodes}
                      selectedIds={field.value}
                      onChange={(ids) => field.onChange(ids)}
                      disabled={isPending}
                      emptyText={t('system:roles.form.deptGrantEmpty')}
                    />
                  )}
                />
              )}
              <FieldError errors={[errors.dept_ids]} />
            </Field>
          ) : null}

          <Field data-invalid={Boolean(errors.remark) || undefined}>
            <FieldLabel htmlFor="role-form-remark">{t('system:roles.form.remarkLabel')}</FieldLabel>
            <ClearableTextarea
              id="role-form-remark"
              placeholder={t('system:roles.form.remarkPlaceholder')}
              clearLabel={t('system:roles.form.clearRemark')}
              aria-invalid={Boolean(errors.remark)}
              disabled={isPending}
              {...register('remark')}
            />
            <FieldError errors={[errors.remark]} />
          </Field>
        </FieldGroup>

        <Field
          className="mt-5 min-h-0 lg:mt-0 lg:h-full"
          data-invalid={Boolean(errors.menu_ids) || undefined}
        >
          <FieldLabel>{t('system:roles.form.menuGrantLabel')}</FieldLabel>
          {menuError ? (
            <ErrorView
              title={t('system:roles.form.optionsLoadFailed')}
              message={menuError.message}
              requestId={menuError instanceof ApiError ? menuError.requestId : null}
              onRetry={onRetryOptions}
            />
          ) : menuLoading ? (
            <LoadingView label={t('system:roles.form.optionsLoading')} />
          ) : (
            <Controller
              control={control}
              name="menu_ids"
              render={({ field }) => (
                <TreeCheckboxPicker
                  ariaLabel={t('system:roles.form.menuGrantAria')}
                  nodes={menuNodes}
                  selectedIds={field.value}
                  onChange={(ids) => field.onChange(ids)}
                  disabled={isPending}
                  cascadeChildren
                  searchable
                  className="lg:flex-1"
                  scrollAreaClassName="h-[45dvh] max-h-[32rem] lg:h-auto lg:max-h-none lg:flex-1"
                  emptyText={t('system:roles.form.menuGrantEmpty')}
                />
              )}
            />
          )}
          <FieldError errors={[errors.menu_ids]} />
        </Field>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={isPending || optionsBlocked}>
          {isPending ? (
            <>
              <Spinner aria-hidden="true" />
              {t('common:actions.submitting')}
            </>
          ) : editingDetail ? (
            t('common:actions.save')
          ) : (
            t('common:actions.create')
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * 角色新建与编辑授权对话框：
 * - 外层持有 useMutation 并在提交期间锁定关闭入口防重复提交；
 * - 编辑态拉取角色详情（queryKey 不含 locale），表单实例 key 仅绑定角色标识，
 *   语言切换及授权选项加载/失败/重试限定在授权树区域呈现，绝不卸载表单实例或清空已填草稿与勾选，
 *   同时在当前语言选项未就绪时保持保存禁用。
 */
export function RoleFormDialog({
  open,
  editingRole,
  menuTree,
  deptOptions,
  optionsLoading = false,
  optionsError = null,
  menuOptionsLoading,
  menuOptionsError,
  deptOptionsLoading,
  deptOptionsError,
  onRetryOptions,
  onOpenChange,
  onSaved,
}: RoleFormDialogProps) {
  const { t } = useTranslation('system');
  const queryClient = useQueryClient();

  const detailQuery = useQuery({
    queryKey: ['system', 'roles', 'detail', editingRole?.id ?? null],
    queryFn: ({ signal }) => getSystemRole(editingRole!.id, signal),
    enabled: open && editingRole !== null,
  });

  const menuNodes = useMemo(() => mapMenusToCheckboxNodes(menuTree), [menuTree]);
  const deptNodes = useMemo(() => mapDeptsToCheckboxNodes(deptOptions), [deptOptions]);

  const effectiveMenuLoading = menuOptionsLoading ?? optionsLoading;
  const effectiveMenuError = menuOptionsError !== undefined ? menuOptionsError : optionsError;
  const effectiveDeptLoading = deptOptionsLoading ?? optionsLoading;
  const effectiveDeptError = deptOptionsError !== undefined ? deptOptionsError : optionsError;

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
      <DialogContent
        showCloseButton={!isPending}
        className="flex h-[90dvh] max-h-[90dvh] flex-col overflow-hidden sm:max-w-6xl"
      >
        <DialogHeader>
          <DialogTitle>
            {editingRole ? t('roles.form.editTitle') : t('roles.form.createTitle')}
          </DialogTitle>
        </DialogHeader>

        {!open ? null : editingRole ? (
          detailQuery.isPending ? (
            <LoadingView label={t('roles.form.detailLoading')} />
          ) : detailQuery.isError ? (
            <ErrorView
              title={t('roles.form.detailLoadFailed')}
              message={
                detailQuery.error instanceof Error
                  ? detailQuery.error.message
                  : t('roles.form.detailLoadFailed')
              }
              requestId={detailQuery.error instanceof ApiError ? detailQuery.error.requestId : null}
              onRetry={() => void detailQuery.refetch()}
            />
          ) : (
            <RoleFormBody
              key={`edit-role-${String(editingRole.id)}`}
              editingDetail={detailQuery.data}
              menuNodes={menuNodes}
              deptNodes={deptNodes}
              menuLoading={effectiveMenuLoading}
              menuError={effectiveMenuError}
              deptLoading={effectiveDeptLoading}
              deptError={effectiveDeptError}
              onRetryOptions={onRetryOptions}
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
            menuLoading={effectiveMenuLoading}
            menuError={effectiveMenuError}
            deptLoading={effectiveDeptLoading}
            deptError={effectiveDeptError}
            onRetryOptions={onRetryOptions}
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
