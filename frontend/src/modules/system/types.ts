import { z } from 'zod';
import type {
  AuthUser,
  BackendAuthDataScope,
  BackendAuthUser,
} from '@/common/auth/AuthProvider';
import { i18n } from '@/common/i18n';
import type { SupportedLocale } from '@/common/i18n/types';

/** 管理员关联的角色摘要（与后端 RoleSummaryRow 对齐）。 */
export interface UserRoleSummary {
  id: number | string;
  code: string;
  name: string;
  data_scope: number;
  status: number;
}

/** 后端管理员完整记录模型（snake_case，不含 password_hash）。 */
export interface SystemUserRecord {
  id: number | string;
  username: string;
  nickname: string;
  email: string | null;
  phone: string | null;
  dept_id: number | string | null;
  dept_name?: string | null;
  role_ids?: readonly (number | string)[];
  roles?: readonly UserRoleSummary[];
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
  /** 本次登录响应中 user.menus 所属语言（优先响应头 Content-Language，缺失回退本次请求语言快照）。 */
  menusLocale: SupportedLocale;
}

export type UserSortField = 'id' | 'username' | 'status' | 'last_login_at' | 'created_at';
export type SortDirection = 'asc' | 'desc';

export interface UserListQuery {
  page: number;
  page_size: number;
  username?: string;
  nickname?: string;
  status?: '' | '0' | '1';
  dept_id?: string;
  include_children?: boolean;
  role_id?: string;
  sort_by?: UserSortField;
  sort_dir?: SortDirection;
}

export interface CreateUserPayload {
  username: string;
  password: string;
  nickname: string;
  dept_id: string | null;
  role_ids?: readonly string[];
  email: string | null;
  phone: string | null;
  remark: string;
  status: number;
}

export interface UpdateUserPayload {
  nickname: string;
  status: number;
  dept_id?: string | null;
  role_ids?: readonly string[];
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

/** 个人中心完整脱敏资料载荷（对应 GET/PUT /api/v1/auth/profile）。 */
export interface ProfileRecord {
  id: number | string;
  username: string;
  nickname: string;
  email: string | null;
  phone: string | null;
  remark: string;
  dept_id: number | string | null;
  dept_name: string | null;
  status: number;
  is_super_admin: boolean;
  roles: readonly UserRoleSummary[];
  data_scope: BackendAuthDataScope;
  last_login_at: string | null;
  last_login_ip: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface UpdateProfilePayload {
  nickname: string;
  email: string | null;
  phone: string | null;
  remark: string;
}

/** 当前账号活跃在线设备会话项（对应 GET /api/v1/auth/sessions）。 */
export interface OnlineSessionRecord {
  session_id: string;
  is_current: boolean;
  ip: string;
  user_agent: string;
  issued_at: string | null;
  expires_at: string | null;
}

export interface OnlineSessionListResponse {
  items: readonly OnlineSessionRecord[];
}

export interface RevokeOtherSessionsResult {
  revoked_count: number;
}

/** 组织部门树节点（对应 GET /api/v1/system/depts）。 */
export interface DeptTreeNode {
  id: number | string;
  parent_id: number | string | null;
  ancestors: string;
  name: string;
  sort: number;
  status: number;
  remark: string;
  created_at: string | null;
  updated_at: string | null;
  children: readonly DeptTreeNode[];
}

/** 启用态部门最小选项树节点（对应 GET /api/v1/system/depts/options）。 */
export interface DeptOptionNode {
  id: number | string;
  parent_id: number | string | null;
  name: string;
  sort: number;
  children: readonly DeptOptionNode[];
}

export interface DeptListQuery {
  name?: string;
  status?: '' | '0' | '1';
}

export interface SaveDeptPayload {
  name: string;
  parent_id: string | null;
  sort: number;
  status: number;
  remark: string;
}

export type MenuNodeType = 1 | 2 | 3;

/** 动态菜单树节点（对应 GET /api/v1/system/menus）。 */
/** 角色授权选项只包含显示和勾选所需字段（title 保留原库值，display_title 为当前语言展示标题）。 */
export interface RoleGrantMenuNode {
  id: number | string;
  title: string;
  display_title?: string;
  permission_code: string | null;
  route_path: string | null;
  selectable?: boolean;
  children: readonly RoleGrantMenuNode[];
}

export interface MenuTreeNode {
  id: number | string;
  parent_id: number | string | null;
  code: string;
  type: MenuNodeType;
  title: string;
  /** 按当前请求语言解析的只读展示标题（编辑表单必须始终绑定与提交原库 title）。 */
  display_title?: string;
  icon: string | null;
  route_path: string | null;
  permission_code: string | null;
  sort: number;
  visible: boolean;
  status: number;
  created_at: string | null;
  updated_at: string | null;
  children: readonly MenuTreeNode[];
}

export interface MenuPermissionOption {
  code: string;
  module: string;
}

export interface MenuListQuery {
  title?: string;
  status?: '' | '0' | '1';
  type?: '' | '1' | '2' | '3';
}

export interface CreateMenuPayload {
  code: string;
  parent_id: string | null;
  type: MenuNodeType;
  title: string;
  icon: string | null;
  route_path: string | null;
  permission_code: string | null;
  sort: number;
  visible: boolean;
  status: number;
}

export interface UpdateMenuPayload {
  parent_id: string | null;
  type: MenuNodeType;
  title: string;
  icon: string | null;
  route_path: string | null;
  permission_code: string | null;
  sort: number;
  visible: boolean;
  status: number;
}

export interface SyncMenusPayload {
  reset?: boolean;
}

export interface SyncMenusResult {
  created: number;
  updated: number;
  skipped: number;
  reset: boolean;
}

export type DataScopeValue = '1' | '2' | '3' | '4' | '5';

export const DATA_SCOPE_LABELS: Readonly<Record<DataScopeValue, string>> = {
  '1': '全部数据',
  '2': '本部门及以下',
  '3': '仅本部门',
  '4': '仅本人',
  '5': '自定义部门',
};

export type RoleSortField = 'id' | 'sort' | 'code' | 'status' | 'created_at';

export interface RoleRecord {
  id: number | string;
  code: string;
  name: string;
  data_scope: number;
  sort: number;
  status: number;
  remark: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface RoleDetailRecord extends RoleRecord {
  menu_ids: readonly (number | string)[];
  dept_ids: readonly (number | string)[];
}

export interface RoleOptionRecord {
  id: number | string;
  code: string;
  name: string;
  data_scope: number;
}

export interface RoleListQuery {
  page: number;
  page_size: number;
  code?: string;
  name?: string;
  status?: '' | '0' | '1';
  data_scope?: '' | DataScopeValue;
  sort_by?: RoleSortField;
  sort_dir?: SortDirection;
}

export interface CreateRolePayload {
  code: string;
  name: string;
  data_scope: number;
  sort: number;
  status: number;
  remark: string;
  menu_ids: readonly string[];
  dept_ids: readonly string[];
}

export interface UpdateRolePayload {
  name: string;
  data_scope: number;
  sort: number;
  status: number;
  remark: string;
  menu_ids: readonly string[];
  dept_ids: readonly string[];
}

export const ROLE_CODE_PATTERN = /^[A-Za-z0-9_-]{2,64}$/;

export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;
export const PHONE_PATTERN = /^[0-9+\-\s]{6,32}$/;
export const MENU_CODE_PATTERN = /^[a-z0-9._-]{2,64}$/;
export const PERMISSION_CODE_PATTERN = /^[a-z0-9_-]+:[a-z0-9_-]+:[a-z0-9_-]+$/;

export type SystemTranslator = (key: string) => string;

const defaultSystemT: SystemTranslator = (key) => i18n.t(`system:${key}`);

export function createLoginFormSchema(t: SystemTranslator = defaultSystemT) {
  return z.object({
    username: z
      .string()
      .trim()
      .min(1, t('validation.usernameRequired'))
      .max(64, t('validation.usernameMax')),
    password: z
      .string()
      .min(1, t('validation.passwordRequired'))
      .max(128, t('validation.passwordLoginMax')),
  });
}
export const loginFormSchema = createLoginFormSchema();
export type LoginFormValues = z.infer<ReturnType<typeof createLoginFormSchema>>;

export function createProfileFormSchema(t: SystemTranslator = defaultSystemT) {
  return z.object({
    nickname: z
      .string()
      .trim()
      .min(1, t('validation.nicknameRequired'))
      .max(64, t('validation.nicknameMax')),
    email: z
      .string()
      .trim()
      .refine((val) => val === '' || (val.length <= 128 && z.string().email().safeParse(val).success), {
        message: t('validation.emailInvalid'),
      }),
    phone: z
      .string()
      .trim()
      .refine((val) => val === '' || PHONE_PATTERN.test(val), {
        message: t('validation.phoneInvalid'),
      }),
    remark: z.string().trim().max(255, t('validation.profileRemarkMax')),
  });
}
export const profileFormSchema = createProfileFormSchema();
export type ProfileFormValues = z.infer<ReturnType<typeof createProfileFormSchema>>;

export function createChangePasswordSchema(t: SystemTranslator = defaultSystemT) {
  return z
    .object({
      current_password: z
        .string()
        .min(1, t('validation.currentPasswordRequired'))
        .max(128, t('validation.passwordLoginMax')),
      new_password: z
        .string()
        .min(8, t('validation.newPasswordMin'))
        .max(64, t('validation.newPasswordMax')),
      new_password_confirmation: z.string().min(1, t('validation.confirmPasswordRequired')),
    })
    .refine((data) => data.new_password !== data.current_password, {
      path: ['new_password'],
      message: t('validation.newPasswordDifferent'),
    })
    .refine((data) => data.new_password === data.new_password_confirmation, {
      path: ['new_password_confirmation'],
      message: t('validation.passwordMismatch'),
    });
}
export const changePasswordSchema = createChangePasswordSchema();
export type ChangePasswordFormValues = z.infer<ReturnType<typeof createChangePasswordSchema>>;

export function createCreateUserFormSchema(t: SystemTranslator = defaultSystemT) {
  return z.object({
    username: z.string().trim().regex(USERNAME_PATTERN, t('validation.usernamePattern')),
    password: z
      .string()
      .min(8, t('validation.passwordMin'))
      .max(64, t('validation.passwordMax')),
    nickname: z
      .string()
      .trim()
      .min(1, t('validation.nicknameRequired'))
      .max(64, t('validation.nicknameMax')),
    dept_id: z.string(),
    role_ids: z.array(z.string()),
    email: z
      .string()
      .trim()
      .refine((val) => val === '' || (val.length <= 128 && z.string().email().safeParse(val).success), {
        message: t('validation.emailInvalid'),
      }),
    phone: z
      .string()
      .trim()
      .refine((val) => val === '' || PHONE_PATTERN.test(val), {
        message: t('validation.phoneInvalid'),
      }),
    remark: z.string().trim().max(255, t('validation.remarkMax')),
    status: z.enum(['0', '1']),
  });
}
export const createUserFormSchema = createCreateUserFormSchema();
export type CreateUserFormValues = z.infer<ReturnType<typeof createCreateUserFormSchema>>;

export function createUpdateUserFormSchema(t: SystemTranslator = defaultSystemT) {
  return z.object({
    nickname: z
      .string()
      .trim()
      .min(1, t('validation.nicknameRequired'))
      .max(64, t('validation.nicknameMax')),
    dept_id: z.string(),
    role_ids: z.array(z.string()),
    email: z
      .string()
      .trim()
      .refine((val) => val === '' || (val.length <= 128 && z.string().email().safeParse(val).success), {
        message: t('validation.emailInvalid'),
      }),
    phone: z
      .string()
      .trim()
      .refine((val) => val === '' || PHONE_PATTERN.test(val), {
        message: t('validation.phoneInvalid'),
      }),
    remark: z.string().trim().max(255, t('validation.remarkMax')),
    status: z.enum(['0', '1']),
  });
}
export const updateUserFormSchema = createUpdateUserFormSchema();
export type UpdateUserFormValues = z.infer<ReturnType<typeof createUpdateUserFormSchema>>;

export function createResetPasswordFormSchema(t: SystemTranslator = defaultSystemT) {
  return z
    .object({
      new_password: z
        .string()
        .min(8, t('validation.newPasswordMin'))
        .max(64, t('validation.newPasswordMax')),
      new_password_confirmation: z.string().min(1, t('validation.confirmPasswordRequired')),
    })
    .refine((data) => data.new_password === data.new_password_confirmation, {
      path: ['new_password_confirmation'],
      message: t('validation.passwordMismatch'),
    });
}
export const resetPasswordFormSchema = createResetPasswordFormSchema();
export type ResetPasswordFormValues = z.infer<ReturnType<typeof createResetPasswordFormSchema>>;

export function createDeptFormSchema(t: SystemTranslator = defaultSystemT) {
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, t('validation.deptNameRequired'))
      .max(64, t('validation.deptNameMax')),
    parent_id: z.string(),
    sort: z
      .string()
      .trim()
      .refine((val) => /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 99999, {
        message: t('validation.sortRange'),
      }),
    status: z.enum(['0', '1']),
    remark: z.string().trim().max(255, t('validation.remarkMax')),
  });
}
export const deptFormSchema = createDeptFormSchema();
export type DeptFormValues = z.infer<ReturnType<typeof createDeptFormSchema>>;

export function createMenuFormSchema(t: SystemTranslator = defaultSystemT) {
  return z
    .object({
      code: z.string().trim().regex(MENU_CODE_PATTERN, t('validation.menuCodePattern')),
      parent_id: z.string(),
      type: z.enum(['1', '2', '3']),
      title: z
        .string()
        .trim()
        .min(1, t('validation.menuTitleRequired'))
        .max(64, t('validation.menuTitleMax')),
      icon: z.string(),
      route_path: z.string().trim().max(128, t('validation.routePathMax')),
      permission_code: z.string().trim().max(128, t('validation.permissionCodeMax')),
      sort: z
        .string()
        .trim()
        .refine((val) => /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 99999, {
          message: t('validation.sortRange'),
        }),
      visible: z.boolean(),
      status: z.enum(['0', '1']),
    })
    .superRefine((data, ctx) => {
      if (data.type === '2') {
        const path = data.route_path.trim();
        if (
          path === '' ||
          !path.startsWith('/') ||
          path.startsWith('//') ||
          path.includes('\\') ||
          path.includes('..') ||
          /\s/.test(path)
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['route_path'],
            message: t('validation.pageRouteInvalid'),
          });
        }
        if (data.permission_code !== '' && !PERMISSION_CODE_PATTERN.test(data.permission_code)) {
          ctx.addIssue({
            code: 'custom',
            path: ['permission_code'],
            message: t('validation.permissionFormat'),
          });
        }
      } else if (data.type === '3') {
        if (data.parent_id === '' || data.parent_id === 'none') {
          ctx.addIssue({
            code: 'custom',
            path: ['parent_id'],
            message: t('validation.buttonParentRequired'),
          });
        }
        if (!PERMISSION_CODE_PATTERN.test(data.permission_code)) {
          ctx.addIssue({
            code: 'custom',
            path: ['permission_code'],
            message: t('validation.buttonPermissionRequired'),
          });
        }
      }
    });
}
export const menuFormSchema = createMenuFormSchema();
export type MenuFormValues = z.infer<ReturnType<typeof createMenuFormSchema>>;

export function createRoleFormSchema(t: SystemTranslator = defaultSystemT) {
  return z
    .object({
      code: z.string().trim().regex(ROLE_CODE_PATTERN, t('validation.roleCodePattern')),
      name: z
        .string()
        .trim()
        .min(1, t('validation.roleNameRequired'))
        .max(64, t('validation.roleNameMax')),
      data_scope: z.enum(['1', '2', '3', '4', '5']),
      sort: z
        .string()
        .trim()
        .refine((val) => /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 99999, {
          message: t('validation.sortRange'),
        }),
      status: z.enum(['0', '1']),
      remark: z.string().trim().max(255, t('validation.remarkMax')),
      menu_ids: z.array(z.string()),
      dept_ids: z.array(z.string()),
    })
    .superRefine((data, ctx) => {
      if (data.data_scope === '5' && data.dept_ids.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['dept_ids'],
          message: t('validation.customScopeDeptRequired'),
        });
      }
    });
}
export const roleFormSchema = createRoleFormSchema();
export type RoleFormValues = z.infer<ReturnType<typeof createRoleFormSchema>>;

/** 将表单空字符串显式转为 null，确保提交后端不混用空串与 null。 */
export function emptyStringToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export interface FlattenedTreeOption {
  id: string;
  label: string;
  depth: number;
  disabled?: boolean;
}

/** 收集树节点自身及全部子孙 ID 集合（用于编辑父节点时禁用自身与子孙防选成环）。 */
export function collectSelfAndDescendantIds<
  T extends { id: number | string; children: readonly T[] },
>(nodes: readonly T[], targetId: string): Set<string> {
  const result = new Set<string>();

  function collectAll(node: T): void {
    result.add(String(node.id));
    for (const child of node.children) {
      collectAll(child);
    }
  }

  function search(list: readonly T[]): boolean {
    for (const node of list) {
      if (String(node.id) === targetId) {
        collectAll(node);
        return true;
      }
      if (search(node.children)) {
        return true;
      }
    }
    return false;
  }

  search(nodes);
  return result;
}

/** 扁平化部门树为带缩进前缀的下拉选项列表。 */
export function flattenDeptTreeOptions<
  T extends { id: number | string; name: string; status?: number; children: readonly T[] },
>(nodes: readonly T[], disabledIds?: ReadonlySet<string>, depth = 0): FlattenedTreeOption[] {
  if (!Array.isArray(nodes)) {
    return [];
  }
  const result: FlattenedTreeOption[] = [];
  for (const node of nodes) {
    const id = String(node.id);
    const prefix = depth > 0 ? `${'— '.repeat(depth)}` : '';
    const suffix = node.status === 0 ? ` (${i18n.t('system:profile.overview.disabledBadge')})` : '';
    result.push({
      id,
      label: `${prefix}${node.name}${suffix}`,
      depth,
      disabled: disabledIds?.has(id) ?? false,
    });
    result.push(...flattenDeptTreeOptions(node.children, disabledIds, depth + 1));
  }
  return result;
}

/** 扁平化菜单树为按目标节点类型过滤的父节点选项（目录/菜单仅可选目录，按钮仅可选页面菜单）。 */
export function flattenMenuParentOptions(
  nodes: readonly MenuTreeNode[],
  targetType: '1' | '2' | '3',
  disabledIds?: ReadonlySet<string>,
  depth = 0
): FlattenedTreeOption[] {
  const result: FlattenedTreeOption[] = [];
  const allowedParentType: MenuNodeType = targetType === '3' ? 2 : 1;

  for (const node of nodes) {
    const id = String(node.id);
    if (node.type === allowedParentType) {
      const prefix = depth > 0 ? `${'— '.repeat(depth)}` : '';
      result.push({
        id,
        label: `${prefix}${node.display_title ?? node.title} (${node.code})`,
        depth,
        disabled: disabledIds?.has(id) ?? false,
      });
    }
    result.push(...flattenMenuParentOptions(node.children, targetType, disabledIds, depth + 1));
  }

  return result;
}
