import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { applyApiValidationErrors } from '@/common/forms/applyValidationErrors';
import { useSubmitLock, type SubmitLockState } from '@/common/hooks/useSubmitLock';
import { ApiError } from '@/common/http/errors';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { createSystemUser, updateSystemUser } from '../api/users';
import {
  createUserFormSchema,
  emptyStringToNull,
  updateUserFormSchema,
  type CreateUserFormValues,
  type SystemUserRecord,
  type UpdateUserFormValues,
} from '../types';

export interface UserFormDialogProps {
  open: boolean;
  editingUser: SystemUserRecord | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

function CreateUserForm({
  submitLock,
  onClose,
  onSaved,
}: {
  submitLock: SubmitLockState;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CreateUserFormValues>({
    resolver: zodResolver(createUserFormSchema),
    defaultValues: {
      username: '',
      password: '',
      nickname: '',
      email: '',
      phone: '',
      remark: '',
      status: '1',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    await submitLock.run(async () => {
      setFormError(null);
      try {
        await createSystemUser({
          username: values.username.trim(),
          password: values.password,
          nickname: values.nickname.trim(),
          email: emptyStringToNull(values.email),
          phone: emptyStringToNull(values.phone),
          remark: values.remark.trim(),
          status: Number(values.status),
        });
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
  });

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="mt-4 space-y-3" noValidate>
      {formError ? <Alert variant="destructive">{formError}</Alert> : null}

      <div className="space-y-1">
        <Label htmlFor="user-create-username">用户名</Label>
        <Input id="user-create-username" disabled={submitLock.isSubmitting} {...register('username')} />
        {errors.username ? (
          <p role="alert" className="text-xs text-destructive">
            {errors.username.message}
          </p>
        ) : null}
      </div>

      <div className="space-y-1">
        <Label htmlFor="user-create-password">初始密码</Label>
        <Input
          id="user-create-password"
          type="password"
          disabled={submitLock.isSubmitting}
          {...register('password')}
        />
        {errors.password ? (
          <p role="alert" className="text-xs text-destructive">
            {errors.password.message}
          </p>
        ) : null}
      </div>

      <div className="space-y-1">
        <Label htmlFor="user-create-nickname">昵称</Label>
        <Input id="user-create-nickname" disabled={submitLock.isSubmitting} {...register('nickname')} />
        {errors.nickname ? (
          <p role="alert" className="text-xs text-destructive">
            {errors.nickname.message}
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="user-create-email">邮箱（可选）</Label>
          <Input id="user-create-email" disabled={submitLock.isSubmitting} {...register('email')} />
          {errors.email ? (
            <p role="alert" className="text-xs text-destructive">
              {errors.email.message}
            </p>
          ) : null}
        </div>
        <div className="space-y-1">
          <Label htmlFor="user-create-phone">联系电话（可选）</Label>
          <Input id="user-create-phone" disabled={submitLock.isSubmitting} {...register('phone')} />
          {errors.phone ? (
            <p role="alert" className="text-xs text-destructive">
              {errors.phone.message}
            </p>
          ) : null}
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="user-create-status">账号状态</Label>
        <Select id="user-create-status" disabled={submitLock.isSubmitting} {...register('status')}>
          <option value="1">启用</option>
          <option value="0">禁用</option>
        </Select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="user-create-remark">备注</Label>
        <Textarea id="user-create-remark" disabled={submitLock.isSubmitting} {...register('remark')} />
        {errors.remark ? (
          <p role="alert" className="text-xs text-destructive">
            {errors.remark.message}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={submitLock.isSubmitting} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={submitLock.isSubmitting}>
          {submitLock.isSubmitting ? '创建中...' : '确认创建'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function UpdateUserForm({
  editingUser,
  submitLock,
  onClose,
  onSaved,
}: {
  editingUser: SystemUserRecord;
  submitLock: SubmitLockState;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<UpdateUserFormValues>({
    resolver: zodResolver(updateUserFormSchema),
    defaultValues: {
      nickname: editingUser.nickname,
      email: editingUser.email ?? '',
      phone: editingUser.phone ?? '',
      remark: editingUser.remark ?? '',
      status: editingUser.status === 1 ? '1' : '0',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    await submitLock.run(async () => {
      setFormError(null);
      try {
        await updateSystemUser(editingUser.id, {
          nickname: values.nickname.trim(),
          status: Number(values.status),
          email: emptyStringToNull(values.email),
          phone: emptyStringToNull(values.phone),
          remark: values.remark.trim(),
        });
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
  });

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="mt-4 space-y-3" noValidate>
      {formError ? <Alert variant="destructive">{formError}</Alert> : null}

      <div className="space-y-1">
        <Label htmlFor="user-edit-username">用户名</Label>
        <Input id="user-edit-username" value={editingUser.username} disabled readOnly />
      </div>

      <div className="space-y-1">
        <Label htmlFor="user-edit-nickname">昵称</Label>
        <Input id="user-edit-nickname" disabled={submitLock.isSubmitting} {...register('nickname')} />
        {errors.nickname ? (
          <p role="alert" className="text-xs text-destructive">
            {errors.nickname.message}
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="user-edit-email">邮箱（可选）</Label>
          <Input id="user-edit-email" disabled={submitLock.isSubmitting} {...register('email')} />
          {errors.email ? (
            <p role="alert" className="text-xs text-destructive">
              {errors.email.message}
            </p>
          ) : null}
        </div>
        <div className="space-y-1">
          <Label htmlFor="user-edit-phone">联系电话（可选）</Label>
          <Input id="user-edit-phone" disabled={submitLock.isSubmitting} {...register('phone')} />
          {errors.phone ? (
            <p role="alert" className="text-xs text-destructive">
              {errors.phone.message}
            </p>
          ) : null}
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="user-edit-status">账号状态</Label>
        <Select id="user-edit-status" disabled={submitLock.isSubmitting} {...register('status')}>
          <option value="1">启用</option>
          <option value="0">禁用</option>
        </Select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="user-edit-remark">备注</Label>
        <Textarea id="user-edit-remark" disabled={submitLock.isSubmitting} {...register('remark')} />
        {errors.remark ? (
          <p role="alert" className="text-xs text-destructive">
            {errors.remark.message}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={submitLock.isSubmitting} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={submitLock.isSubmitting}>
          {submitLock.isSubmitting ? '保存中...' : '保存修改'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * 管理员新建与编辑对话框。
 * 将提交锁提升到对话框外层并在提交期间锁定所有关闭入口（ESC/遮罩/关闭按钮），
 * 即使父组件强制关闭并重开也不会丢失在途提交锁。
 */
export function UserFormDialog({ open, editingUser, onOpenChange, onSaved }: UserFormDialogProps) {
  const submitLock = useSubmitLock();

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submitLock.isSubmitting) {
      return;
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} preventClose={submitLock.isSubmitting}>
      <DialogHeader>
        <DialogTitle>{editingUser ? '编辑管理员' : '新建管理员'}</DialogTitle>
        <DialogDescription>
          {editingUser
            ? '更新管理员基础信息或状态；切换为禁用后将立即吊销该账号全部在线会话。'
            : '创建新的普通管理员账号，邮箱与电话留空将按 null 存储。'}
        </DialogDescription>
      </DialogHeader>

      {open ? (
        editingUser ? (
          <UpdateUserForm
            key={`edit-${editingUser.id}`}
            editingUser={editingUser}
            submitLock={submitLock}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : (
          <CreateUserForm
            key="create"
            submitLock={submitLock}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        )
      ) : null}
    </Dialog>
  );
}
