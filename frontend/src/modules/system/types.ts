import { z } from 'zod';
import type { AuthUser, BackendAuthUser } from '@/common/auth/AuthProvider';

/** 后端管理员完整记录模型（snake_case，不含 password_hash）。 */
export interface SystemUserRecord {
  id: number | string;
  username: string;
  nickname: string;
  email: string | null;
  phone: string | null;
  dept_id: number | string | null;
  status: number;
  is_super_admin: boolean;
  remark: string;
  last_login_at: string | null;
  last_login_ip: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface BackendLoginResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: BackendAuthUser;
}

export interface LoginResult {
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
}

export type UserSortField = 'id' | 'username' | 'status' | 'last_login_at' | 'created_at';
export type SortDirection = 'asc' | 'desc';

export interface UserListQuery {
  page: number;
  page_size: number;
  username?: string;
  nickname?: string;
  status?: '' | '0' | '1';
  sort_by?: UserSortField;
  sort_dir?: SortDirection;
}

export interface CreateUserPayload {
  username: string;
  password: string;
  nickname: string;
  email: string | null;
  phone: string | null;
  remark: string;
  status: number;
}

export interface UpdateUserPayload {
  nickname: string;
  status: number;
  email: string | null;
  phone: string | null;
  remark: string;
}

export interface ResetPasswordPayload {
  new_password: string;
  new_password_confirmation: string;
}

export interface ChangePasswordPayload {
  current_password: string;
  new_password: string;
  new_password_confirmation: string;
}

export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;
export const PHONE_PATTERN = /^[0-9+\-\s]{6,32}$/;

export const loginFormSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(64, '用户名不能超过 64 个字符'),
  password: z.string().min(1, '请输入密码').max(128, '密码不能超过 128 个字符'),
});
export type LoginFormValues = z.infer<typeof loginFormSchema>;

export const changePasswordSchema = z
  .object({
    current_password: z.string().min(1, '请输入当前密码').max(128, '密码不能超过 128 个字符'),
    new_password: z.string().min(8, '新密码至少 8 位').max(64, '新密码不能超过 64 位'),
    new_password_confirmation: z.string().min(1, '请再次输入新密码'),
  })
  .refine((data) => data.new_password !== data.current_password, {
    path: ['new_password'],
    message: '新密码不能与当前密码相同',
  })
  .refine((data) => data.new_password === data.new_password_confirmation, {
    path: ['new_password_confirmation'],
    message: '两次输入的新密码不一致',
  });
export type ChangePasswordFormValues = z.infer<typeof changePasswordSchema>;

export const createUserFormSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(USERNAME_PATTERN, '用户名需为 3-64 位字母、数字、下划线或短横线'),
  password: z.string().min(8, '密码至少 8 位').max(64, '密码不能超过 64 位'),
  nickname: z.string().trim().min(1, '请输入昵称').max(64, '昵称不能超过 64 个字符'),
  email: z
    .string()
    .trim()
    .refine((val) => val === '' || (val.length <= 128 && z.string().email().safeParse(val).success), {
      message: '请输入有效邮箱地址（不超过 128 个字符）',
    }),
  phone: z
    .string()
    .trim()
    .refine((val) => val === '' || PHONE_PATTERN.test(val), {
      message: '联系电话需为 6-32 位数字、空格、+ 或 -',
    }),
  remark: z.string().trim().max(255, '备注不能超过 255 个字符'),
  status: z.enum(['0', '1']),
});
export type CreateUserFormValues = z.infer<typeof createUserFormSchema>;

export const updateUserFormSchema = z.object({
  nickname: z.string().trim().min(1, '请输入昵称').max(64, '昵称不能超过 64 个字符'),
  email: z
    .string()
    .trim()
    .refine((val) => val === '' || (val.length <= 128 && z.string().email().safeParse(val).success), {
      message: '请输入有效邮箱地址（不超过 128 个字符）',
    }),
  phone: z
    .string()
    .trim()
    .refine((val) => val === '' || PHONE_PATTERN.test(val), {
      message: '联系电话需为 6-32 位数字、空格、+ 或 -',
    }),
  remark: z.string().trim().max(255, '备注不能超过 255 个字符'),
  status: z.enum(['0', '1']),
});
export type UpdateUserFormValues = z.infer<typeof updateUserFormSchema>;

export const resetPasswordFormSchema = z
  .object({
    new_password: z.string().min(8, '新密码至少 8 位').max(64, '新密码不能超过 64 位'),
    new_password_confirmation: z.string().min(1, '请再次输入新密码'),
  })
  .refine((data) => data.new_password === data.new_password_confirmation, {
    path: ['new_password_confirmation'],
    message: '两次输入的新密码不一致',
  });
export type ResetPasswordFormValues = z.infer<typeof resetPasswordFormSchema>;

/** 将表单空字符串显式转为 null，确保提交后端不混用空串与 null。 */
export function emptyStringToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
