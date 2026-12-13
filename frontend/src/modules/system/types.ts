import { z } from 'zod';
import type {
  AuthUser,
  BackendAuthDataScope,
  BackendAuthUser,
} from '@/common/auth/AuthProvider';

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
/** 角色授权选项只包含显示和勾选所需字段。 */
export interface RoleGrantMenuNode {
  id: number | string;
  title: string;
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

export const loginFormSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(64, '用户名不能超过 64 个字符'),
  password: z.string().min(1, '请输入密码').max(128, '密码不能超过 128 个字符'),
});
export type LoginFormValues = z.infer<typeof loginFormSchema>;

export const profileFormSchema = z.object({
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
  remark: z.string().trim().max(255, '自我简介不能超过 255 个字符'),
});
export type ProfileFormValues = z.infer<typeof profileFormSchema>;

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
  dept_id: z.string(),
  role_ids: z.array(z.string()),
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
  dept_id: z.string(),
  role_ids: z.array(z.string()),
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

export const deptFormSchema = z.object({
  name: z.string().trim().min(1, '请输入部门名称').max(64, '部门名称不能超过 64 个字符'),
  parent_id: z.string(),
  sort: z
    .string()
    .trim()
    .refine((val) => /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 99999, {
      message: '排序号需为 0 至 99999 的整数',
    }),
  status: z.enum(['0', '1']),
  remark: z.string().trim().max(255, '备注不能超过 255 个字符'),
});
export type DeptFormValues = z.infer<typeof deptFormSchema>;

export const menuFormSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(MENU_CODE_PATTERN, '菜单编码需为 2-64 位小写字母、数字、点、下划线或短横线'),
    parent_id: z.string(),
    type: z.enum(['1', '2', '3']),
    title: z.string().trim().min(1, '请输入菜单标题').max(64, '标题不能超过 64 个字符'),
    icon: z.string(),
    route_path: z.string().trim().max(128, '路由路径不能超过 128 个字符'),
    permission_code: z.string().trim().max(128, '权限码不能超过 128 个字符'),
    sort: z
      .string()
      .trim()
      .refine((val) => /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 99999, {
        message: '排序号需为 0 至 99999 的整数',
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
          message: '页面菜单必须填写以单斜杠 "/" 开头的合法站内路径（不得含反斜杠或相对跳转）',
        });
      }
      if (data.permission_code !== '' && !PERMISSION_CODE_PATTERN.test(data.permission_code)) {
        ctx.addIssue({
          code: 'custom',
          path: ['permission_code'],
          message: '权限码格式需为 <module>:<resource>:<action>',
        });
      }
    } else if (data.type === '3') {
      if (data.parent_id === '' || data.parent_id === 'none') {
        ctx.addIssue({
          code: 'custom',
          path: ['parent_id'],
          message: '按钮节点必须挂载在页面菜单下',
        });
      }
      if (!PERMISSION_CODE_PATTERN.test(data.permission_code)) {
        ctx.addIssue({
          code: 'custom',
          path: ['permission_code'],
          message: '按钮节点必须绑定合法权限码（<module>:<resource>:<action>）',
        });
      }
    }
  });
export type MenuFormValues = z.infer<typeof menuFormSchema>;

export const roleFormSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(ROLE_CODE_PATTERN, '角色编码需为 2-64 位字母、数字、下划线或短横线'),
    name: z.string().trim().min(1, '请输入角色名称').max(64, '角色名称不能超过 64 个字符'),
    data_scope: z.enum(['1', '2', '3', '4', '5']),
    sort: z
      .string()
      .trim()
      .refine((val) => /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 99999, {
        message: '排序号需为 0 至 99999 的整数',
      }),
    status: z.enum(['0', '1']),
    remark: z.string().trim().max(255, '备注不能超过 255 个字符'),
    menu_ids: z.array(z.string()),
    dept_ids: z.array(z.string()),
  })
  .superRefine((data, ctx) => {
    if (data.data_scope === '5' && data.dept_ids.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['dept_ids'],
        message: '自定义数据权限至少需要选择一个部门',
      });
    }
  });
export type RoleFormValues = z.infer<typeof roleFormSchema>;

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
    const suffix = node.status === 0 ? ' (已禁用)' : '';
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
        label: `${prefix}${node.title} (${node.code})`,
        depth,
        disabled: disabledIds?.has(id) ?? false,
      });
    }
    result.push(...flattenMenuParentOptions(node.children, targetType, disabledIds, depth + 1));
  }

  return result;
}
