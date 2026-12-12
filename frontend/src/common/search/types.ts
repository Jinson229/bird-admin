/**
 * 全局命令搜索显式同步分组契约：
 * 一期承载前端本地菜单搜索源（MenuSearchProvider），通过显式 props 列表注入，
 * 禁止隐式全局事件总线或 Proxy 魔术；后续如需扩展远程异步搜索或非路由快捷动作可再按需演进接口。
 */

export interface GlobalSearchItem {
  /** 全局唯一条目标识（菜单条目采用 `menu:${normalizedPath}`）。 */
  readonly id: string;
  /** 主展示标题（纯页面名称，如「管理员管理」）。 */
  readonly title: string;
  /** 祖先目录链路文案（如「系统管理 / 管理员管理」）。 */
  readonly breadcrumb: string;
  /** 规范化后的安全站内路径（如 `/system/users`）。 */
  readonly path: string;
  /** 白名单图标名称（由 MenuIcon 渲染）。 */
  readonly icon?: string | null;
  /** 归一化检索文本（标题 + 祖先目录 + 路由路径，全部小写）。 */
  readonly searchText: string;
}

export interface GlobalSearchGroup {
  readonly providerId: string;
  readonly label: string;
  readonly items: readonly GlobalSearchItem[];
}

export interface GlobalSearchProvider {
  readonly id: string;
  readonly label: string;
  readonly search: (query: string) => readonly GlobalSearchItem[];
}
