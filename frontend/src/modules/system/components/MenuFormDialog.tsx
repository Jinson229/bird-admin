import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { MenuIcon } from '@/common/components/MenuIcon';
import { notify } from '@/common/feedback/notify';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useRevalidateErrorsOnLocaleChange } from '@/common/forms/useRevalidateErrorsOnLocaleChange';
import { ApiError } from '@/common/http/errors';
import { useLocale } from '@/common/i18n/I18nProvider';
import { getMenuIconLabel, MENU_ICON_NAMES } from '@/common/module/iconMap';
import { useRegisteredRouteOptions } from '@/common/module/ModuleRegistryContext';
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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { createSystemMenu, updateSystemMenu } from '../api/menus';
import {
  collectSelfAndDescendantIds,
  createMenuFormSchema,
  emptyStringToNull,
  flattenMenuParentOptions,
  type CreateMenuPayload,
  type MenuFormValues,
  type MenuNodeType,
  type MenuPermissionOption,
  type MenuTreeNode,
  type UpdateMenuPayload,
} from '../types';

const CREATE_MENU_MUTATION_KEY = ['system', 'menus', 'create'] as const;
const UPDATE_MENU_MUTATION_KEY = ['system', 'menus', 'update'] as const;

const NO_PARENT_VALUE = 'none';
const NO_ICON_VALUE = 'none';
const NO_PERM_VALUE = 'none';
const CUSTOM_ROUTE_VALUE = '__custom__';

export interface MenuFormDialogProps {
  open: boolean;
  editingMenu: MenuTreeNode | null;
  defaultParent?: MenuTreeNode | null;
  menuTree: readonly MenuTreeNode[];
  permissionOptions: readonly MenuPermissionOption[];
  canManageAuthorization?: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

function MenuFormBody({
  editingMenu,
  defaultParent,
  menuTree,
  permissionOptions,
  canManageAuthorization = false,
  isPending,
  onCreate,
  onUpdate,
  onClose,
  onSaved,
}: {
  editingMenu: MenuTreeNode | null;
  defaultParent?: MenuTreeNode | null;
  menuTree: readonly MenuTreeNode[];
  permissionOptions: readonly MenuPermissionOption[];
  canManageAuthorization?: boolean;
  isPending: boolean;
  onCreate: (payload: CreateMenuPayload) => Promise<MenuTreeNode | undefined>;
  onUpdate: (id: number | string, payload: UpdateMenuPayload) => Promise<MenuTreeNode | undefined>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation(['system', 'common']);
  const { locale } = useLocale();
  const [formError, setFormError] = useState<string | null>(null);
  const registeredRoutes = useRegisteredRouteOptions();

  const schema = useMemo(() => createMenuFormSchema((key) => t(`system:${key}`)), [t]);

  const menuTypeItems = useMemo<Record<'1' | '2' | '3', string>>(
    () => ({
      '1': t('system:menus.types.1'),
      '2': t('system:menus.types.2'),
      '3': t('system:menus.types.3Form'),
    }),
    [t]
  );

  const menuStatusItems = useMemo<Record<'1' | '0', string>>(
    () => ({
      '1': t('common:status.enabled'),
      '0': t('common:status.disabled'),
    }),
    [t]
  );

  const initialType: '1' | '2' | '3' = editingMenu
    ? (String(editingMenu.type) as '1' | '2' | '3')
    : defaultParent?.type === 2
      ? '3'
      : '2';

  const initialParentValue = editingMenu
    ? editingMenu.parent_id !== null
      ? String(editingMenu.parent_id)
      : NO_PARENT_VALUE
    : defaultParent
      ? String(defaultParent.id)
      : NO_PARENT_VALUE;

  const {
    register,
    control,
    handleSubmit,
    setError,
    setValue,
    trigger,
    formState: { errors },
  } = useForm<MenuFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      code: editingMenu?.code ?? '',
      parent_id: initialParentValue,
      type: initialType,
      // 编辑始终绑定数据库原始 title，防止英文界面编辑其他字段时把 display_title 误写回数据库
      title: editingMenu?.title ?? '',
      icon: editingMenu?.icon ?? NO_ICON_VALUE,
      route_path: editingMenu?.route_path ?? '',
      permission_code: editingMenu?.permission_code ?? '',
      sort: String(editingMenu?.sort ?? 0),
      visible: editingMenu ? editingMenu.visible : initialType !== '3',
      status: editingMenu?.status === 0 ? '0' : '1',
    },
  });

  useRevalidateErrorsOnLocaleChange({
    errors,
    trigger,
    disabled: isPending,
  });

  const currentType = useWatch({ control, name: 'type' });
  const currentRoutePath = useWatch({ control, name: 'route_path' });
  const currentParentId = useWatch({ control, name: 'parent_id' });

  const disabledIds = useMemo(() => {
    if (!editingMenu) {
      return undefined;
    }
    return collectSelfAndDescendantIds(menuTree, String(editingMenu.id));
  }, [menuTree, editingMenu]);

  const parentOptions = useMemo(
    () => flattenMenuParentOptions(menuTree, currentType, disabledIds),
    [menuTree, currentType, disabledIds]
  );

  const parentItemsMap = useMemo(() => {
    const map: Record<string, string> =
      currentType === '3'
        ? { [NO_PARENT_VALUE]: t('system:menus.form.buttonParentPlaceholder') }
        : { [NO_PARENT_VALUE]: t('system:menus.form.rootNode') };
    for (const opt of parentOptions) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [currentType, parentOptions, t]);

  const iconItemsMap = useMemo(() => {
    const map: Record<string, string> = { [NO_ICON_VALUE]: t('system:menus.form.noIcon') };
    for (const name of MENU_ICON_NAMES) {
      map[name] = getMenuIconLabel(name, locale);
    }
    return map;
  }, [t, locale]);

  const permissionItemsMap = useMemo(() => {
    const map: Record<string, string> = {
      [NO_PERM_VALUE]:
        currentType === '3'
          ? t('system:menus.form.permissionPlaceholder')
          : t('system:menus.form.noPermission'),
    };
    for (const opt of permissionOptions) {
      map[opt.code] = `${opt.code} (${opt.module})`;
    }
    return map;
  }, [currentType, permissionOptions, t]);

  const routeItemsMap = useMemo(() => {
    const map: Record<string, string> = {
      [CUSTOM_ROUTE_VALUE]: t('system:menus.form.customRouteOption'),
    };
    for (const r of registeredRoutes) {
      map[r.path] = `${r.label} (${r.path})`;
    }
    return map;
  }, [registeredRoutes, t]);

  const matchedRegisteredRoute = useMemo(
    () => registeredRoutes.find((r) => r.path === currentRoutePath.trim()) ?? null,
    [registeredRoutes, currentRoutePath]
  );

  const handleTypeChange = (nextType: '1' | '2' | '3') => {
    setValue('type', nextType, { shouldValidate: true });
    if (nextType === '1') {
      setValue('route_path', '');
      setValue('permission_code', '');
    } else if (nextType === '3') {
      setValue('route_path', '');
      setValue('icon', NO_ICON_VALUE);
      setValue('visible', false);
    }

    // 检查当前已选 parent_id 在切换类型后是否仍处于合法父节点白名单中
    const nextOptions = flattenMenuParentOptions(menuTree, nextType, disabledIds);
    const validIds = new Set(nextOptions.filter((o) => !o.disabled).map((o) => o.id));
    if (currentParentId !== NO_PARENT_VALUE && !validIds.has(currentParentId)) {
      setValue('parent_id', NO_PARENT_VALUE);
    }
  };

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    const numericType = Number(values.type) as MenuNodeType;
    const resolvedParentId =
      values.parent_id === '' || values.parent_id === NO_PARENT_VALUE
        ? null
        : values.parent_id.trim();
    const resolvedIcon =
      numericType === 3 || values.icon === '' || values.icon === NO_ICON_VALUE
        ? null
        : values.icon;
    const resolvedRoutePath = numericType === 2 ? emptyStringToNull(values.route_path) : null;
    const resolvedPermission =
      numericType === 1 || values.permission_code === '' || values.permission_code === NO_PERM_VALUE
        ? null
        : values.permission_code.trim();

    const basePayload: UpdateMenuPayload = {
      parent_id: resolvedParentId,
      type: numericType,
      title: values.title.trim(),
      icon: resolvedIcon,
      route_path: resolvedRoutePath,
      permission_code: resolvedPermission,
      sort: Number(values.sort.trim()),
      visible: numericType === 3 ? false : values.visible,
      status: Number(values.status),
    };

    try {
      const saved = editingMenu
        ? await onUpdate(editingMenu.id, basePayload)
        : await onCreate({ code: values.code.trim(), ...basePayload });
      if (!saved) {
        return;
      }
      notify.success(
        editingMenu ? t('system:menus.toasts.updated') : t('system:menus.toasts.created')
      );
      onSaved();
      onClose();
    } catch (err: unknown) {
      if (applyApiValidationErrors(err, setError)) {
        return;
      }
      if (err instanceof ApiError) {
        setFormError(err.message || t('system:menus.form.saveFailed'));
        return;
      }
      setFormError(t('system:menus.form.networkError'));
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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.type) || undefined}>
            <FieldLabel htmlFor="menu-form-type">{t('system:menus.form.typeLabel')}</FieldLabel>
            <Controller
              control={control}
              name="type"
              render={({ field }) => (
                <Select
                  items={menuTypeItems}
                  value={field.value}
                  onValueChange={(val) => {
                    if (val === '1' || val === '2' || val === '3') {
                      handleTypeChange(val);
                    }
                  }}
                  disabled={isPending || !canManageAuthorization}
                >
                  <SelectTrigger id="menu-form-type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">{t('system:menus.types.1')}</SelectItem>
                    <SelectItem value="2">{t('system:menus.types.2')}</SelectItem>
                    <SelectItem value="3">{t('system:menus.types.3Form')}</SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
            <FieldError errors={[errors.type]} />
          </Field>

          <Field data-invalid={Boolean(errors.code) || undefined}>
            <FieldLabel htmlFor="menu-form-code">{t('system:menus.form.codeLabel')}</FieldLabel>
            <ClearableInput
              id="menu-form-code"
              placeholder={t('system:menus.form.codePlaceholder')}
              clearLabel={t('system:menus.form.clearCode')}
              aria-invalid={Boolean(errors.code)}
              disabled={isPending || Boolean(editingMenu)}
              readOnly={Boolean(editingMenu)}
              {...register('code')}
            />
            <FieldError errors={[errors.code]} />
          </Field>
        </div>

        <Field data-invalid={Boolean(errors.parent_id) || undefined}>
          <FieldLabel htmlFor="menu-form-parent">
            {currentType === '3'
              ? t('system:menus.form.buttonParentLabel')
              : t('system:menus.form.parentLabel')}
          </FieldLabel>
          <Controller
            control={control}
            name="parent_id"
            render={({ field }) => (
              <ClearableSelect
                className="w-full"
                clearable={currentType !== '3'}
                hasValue={field.value !== NO_PARENT_VALUE}
                disabled={isPending || !canManageAuthorization}
                clearLabel={t('system:menus.form.clearParent')}
                onClear={() => field.onChange(NO_PARENT_VALUE)}
              >
                <Select
                  items={parentItemsMap}
                  value={field.value}
                  onValueChange={(val) => {
                    if (typeof val === 'string') {
                      field.onChange(val);
                    }
                  }}
                  disabled={isPending || !canManageAuthorization}
                >
                  <SelectTrigger id="menu-form-parent" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_PARENT_VALUE} disabled={currentType === '3'}>
                      {currentType === '3'
                        ? t('system:menus.form.buttonParentPlaceholder')
                        : t('system:menus.form.rootNode')}
                    </SelectItem>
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

        <Field data-invalid={Boolean(errors.title) || undefined}>
          <FieldLabel htmlFor="menu-form-title">{t('system:menus.form.titleLabel')}</FieldLabel>
          <ClearableInput
            id="menu-form-title"
            placeholder={t('system:menus.form.titlePlaceholder')}
            clearLabel={t('system:menus.form.clearTitle')}
            aria-invalid={Boolean(errors.title)}
            disabled={isPending}
            {...register('title')}
          />
          <FieldDescription>{t('system:menus.form.titleRawHint')}</FieldDescription>
          <FieldError errors={[errors.title]} />
        </Field>

        {currentType !== '3' ? (
          <Field data-invalid={Boolean(errors.icon) || undefined}>
            <FieldLabel htmlFor="menu-form-icon">{t('system:menus.form.iconLabel')}</FieldLabel>
            <Controller
              control={control}
              name="icon"
              render={({ field }) => (
                <ClearableSelect
                  className="w-full"
                  hasValue={field.value !== NO_ICON_VALUE}
                  disabled={isPending}
                  clearLabel={t('system:menus.form.clearIcon')}
                  onClear={() => field.onChange(NO_ICON_VALUE)}
                >
                  <Select
                    items={iconItemsMap}
                    value={field.value}
                    onValueChange={(val) => {
                      if (typeof val === 'string') {
                        field.onChange(val);
                      }
                    }}
                    disabled={isPending}
                  >
                    <SelectTrigger id="menu-form-icon" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_ICON_VALUE}>{t('system:menus.form.noIcon')}</SelectItem>
                      {MENU_ICON_NAMES.map((iconName) => (
                        <SelectItem key={iconName} value={iconName}>
                          <span className="inline-flex items-center gap-2">
                            <MenuIcon name={iconName} className="size-4" />
                            <span>{getMenuIconLabel(iconName, locale)}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </ClearableSelect>
              )}
            />
            <FieldError errors={[errors.icon]} />
          </Field>
        ) : null}

        {currentType === '2' ? (
          <>
            {registeredRoutes.length > 0 ? (
              <Field>
                <FieldLabel htmlFor="menu-form-route-preset">
                  {t('system:menus.form.routeSelectAria')}
                </FieldLabel>
                <Select
                  items={routeItemsMap}
                  value={matchedRegisteredRoute ? matchedRegisteredRoute.path : CUSTOM_ROUTE_VALUE}
                  onValueChange={(val) => {
                    if (typeof val === 'string' && val !== CUSTOM_ROUTE_VALUE) {
                      setValue('route_path', val, { shouldValidate: true });
                      const preset = registeredRoutes.find((r) => r.path === val);
                      if (preset?.permission) {
                        setValue('permission_code', preset.permission, { shouldValidate: true });
                      }
                    }
                  }}
                  disabled={isPending || !canManageAuthorization}
                >
                  <SelectTrigger id="menu-form-route-preset" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={CUSTOM_ROUTE_VALUE}>
                      {t('system:menus.form.customRouteOption')}
                    </SelectItem>
                    {registeredRoutes.map((route) => (
                      <SelectItem key={route.path} value={route.path}>
                        {route.label} ({route.path})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}

            <Field data-invalid={Boolean(errors.route_path) || undefined}>
              <FieldLabel htmlFor="menu-form-route-path">
                {t('system:menus.form.routeSelectLabel')}
              </FieldLabel>
              <Controller
                control={control}
                name="route_path"
                render={({ field }) => (
                  <ClearableInput
                    {...field}
                    id="menu-form-route-path"
                    placeholder={t('system:menus.form.routeInputPlaceholder')}
                    clearLabel={t('system:menus.form.clearRoute')}
                    aria-invalid={Boolean(errors.route_path)}
                    disabled={isPending || !canManageAuthorization}
                  />
                )}
              />
              {registeredRoutes.length > 0 &&
              currentRoutePath.trim() !== '' &&
              !matchedRegisteredRoute ? (
                <FieldDescription className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  {t('system:menus.form.routeUnregisteredHint', {
                    defaultValue: '该路径尚未在前端模块路由表注册，点击侧边栏可能呈现 404 页面。',
                  })}
                </FieldDescription>
              ) : null}
              <FieldError errors={[errors.route_path]} />
            </Field>
          </>
        ) : null}

        {currentType !== '1' ? (
          <Field data-invalid={Boolean(errors.permission_code) || undefined}>
            <FieldLabel htmlFor="menu-form-permission">
              {t('system:menus.form.permissionLabel')}
              {currentType === '3'
                ? t('system:menus.form.permissionRequiredSuffix')
                : t('system:menus.form.permissionOptionalSuffix')}
            </FieldLabel>
            <Controller
              control={control}
              name="permission_code"
              render={({ field }) => (
                <ClearableSelect
                  className="w-full"
                  clearable={currentType !== '3'}
                  hasValue={field.value !== ''}
                  disabled={isPending || !canManageAuthorization}
                  clearLabel={t('system:menus.form.clearPermission')}
                  onClear={() => field.onChange('')}
                >
                  <Select
                    items={permissionItemsMap}
                    value={field.value === '' ? NO_PERM_VALUE : field.value}
                    onValueChange={(val) => {
                      if (typeof val === 'string') {
                        field.onChange(val === NO_PERM_VALUE ? '' : val);
                      }
                    }}
                    disabled={isPending || !canManageAuthorization}
                  >
                    <SelectTrigger id="menu-form-permission" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_PERM_VALUE} disabled={currentType === '3'}>
                        {currentType === '3'
                          ? t('system:menus.form.permissionPlaceholder')
                          : t('system:menus.form.noPermission')}
                      </SelectItem>
                      {permissionOptions.map((opt) => (
                        <SelectItem key={opt.code} value={opt.code}>
                          {opt.code} ({opt.module})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </ClearableSelect>
              )}
            />
            <FieldError errors={[errors.permission_code]} />
          </Field>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field data-invalid={Boolean(errors.sort) || undefined}>
            <FieldLabel htmlFor="menu-form-sort">{t('system:menus.form.sortLabel')}</FieldLabel>
            <Input
              id="menu-form-sort"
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
            <FieldLabel htmlFor="menu-form-status">{t('system:menus.form.statusLabel')}</FieldLabel>
            <Controller
              control={control}
              name="status"
              render={({ field }) => (
                <Select
                  items={menuStatusItems}
                  value={field.value}
                  onValueChange={(val) => {
                    if (val === '0' || val === '1') {
                      field.onChange(val);
                    }
                  }}
                  disabled={isPending || !canManageAuthorization}
                >
                  <SelectTrigger id="menu-form-status" className="w-full">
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

          {currentType !== '3' ? (
            <Field>
              <FieldLabel htmlFor="menu-form-visible">
                {t('system:menus.form.visibleLabel')}
              </FieldLabel>
              <div className="flex h-8 items-center gap-2">
                <Controller
                  control={control}
                  name="visible"
                  render={({ field }) => (
                    <Switch
                      id="menu-form-visible"
                      checked={field.value}
                      onCheckedChange={(checked) => field.onChange(checked)}
                      disabled={isPending}
                    />
                  )}
                />
              </div>
            </Field>
          ) : null}
        </div>
      </FieldGroup>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={isPending} onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Spinner aria-hidden="true" />
              {t('common:actions.submitting')}
            </>
          ) : editingMenu ? (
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
 * 菜单新建与编辑对话框：
 * - 外层 useMutation + disablePointerDismissal 防止重复提交；
 * - 严格执行 3x3 父子类型嵌套矩阵与不可变 code 约束；
 * - 联动 ModuleRegistry 已注册路由与后端 permission-options 权限码下拉。
 */
export function MenuFormDialog({
  open,
  editingMenu,
  defaultParent,
  menuTree,
  permissionOptions,
  canManageAuthorization = false,
  onOpenChange,
  onSaved,
}: MenuFormDialogProps) {
  const { t } = useTranslation('system');
  const queryClient = useQueryClient();

  const createMutation = useMutation({
    mutationKey: CREATE_MENU_MUTATION_KEY,
    mutationFn: (payload: CreateMenuPayload) => createSystemMenu(payload),
  });

  const updateMutation = useMutation({
    mutationKey: UPDATE_MENU_MUTATION_KEY,
    mutationFn: ({ id, payload }: { id: number | string; payload: UpdateMenuPayload }) =>
      updateSystemMenu(id, payload),
  });

  const isPending = createMutation.isPending || updateMutation.isPending;
  useSubmitLock(isPending, 'menu-form');

  const handleCreate = async (payload: CreateMenuPayload) => {
    if (isPending || queryClient.isMutating({ mutationKey: CREATE_MENU_MUTATION_KEY }) > 0) {
      return undefined;
    }
    return createMutation.mutateAsync(payload);
  };

  const handleUpdate = async (id: number | string, payload: UpdateMenuPayload) => {
    if (isPending || queryClient.isMutating({ mutationKey: UPDATE_MENU_MUTATION_KEY }) > 0) {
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
      <DialogContent showCloseButton={!isPending} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {editingMenu ? t('menus.form.editTitle') : t('menus.form.createTitle')}
          </DialogTitle>
        </DialogHeader>

        {open ? (
          <MenuFormBody
            key={
              editingMenu
                ? `edit-menu-${editingMenu.id}`
                : `create-menu-${defaultParent?.id ?? 'root'}`
            }
            editingMenu={editingMenu}
            defaultParent={defaultParent}
            menuTree={menuTree}
            permissionOptions={permissionOptions}
            canManageAuthorization={canManageAuthorization}
            isPending={isPending}
            onCreate={handleCreate}
            onUpdate={handleUpdate}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
