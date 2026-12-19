import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuth, type AuthMenuNode, type AuthStatus } from '@/common/auth/AuthProvider';
import { notify } from '@/common/feedback/notify';
import { i18n, type SupportedLocale } from '@/common/i18n';
import { useLocale } from '@/common/i18n/I18nProvider';
import { normalizeRoutePath } from '@/common/module/registry';
import type { ModuleRegistry } from '@/common/module/types';
import { resolveDisplayNavigationTree } from './displayMenus';
import {
  PAGE_ICON_DASHBOARD,
  resolveRouteMeta,
  resolveSpecialPageTitle,
  type ResolvedRouteMeta,
} from './pageTitle';

export interface TabItem {
  /** 规范化后的站内路径（作为唯一去重键，如 /system/users）。 */
  readonly key: string;
  /** 该标签最近一次访问的完整站内地址（含 search 与 hash）。 */
  readonly fullPath: string;
  /** 纯页面名称（动态菜单优先、回退注册路由标题，不含系统名后缀）。 */
  readonly title: string;
  /** 白名单页面图标名称（动态菜单优先、回退注册路由图标）。 */
  readonly icon?: string | null;
  /** 本次打开的唯一实例标识，用于防止关闭后迟到回调或重开旧状态污染新实例。 */
  readonly instanceId: number;
  /** 权限码（用于认证刷新后按最新权限自动移除失权标签）。 */
  readonly permission?: string;
}

interface StoredPageStateEntry {
  readonly instanceId: number;
  readonly sessionEpoch: number;
  readonly state: unknown;
}

interface StoredScrollEntry {
  readonly instanceId: number;
  readonly sessionEpoch: number;
  readonly top: number;
}

interface TabsStoreSnapshot {
  readonly sessionEpoch: number;
  readonly tabs: readonly TabItem[];
  readonly version: number;
}

/**
 * 仅驻留在当前应用实例内存中的显式标签状态仓库（零 localStorage 持久化、零 Proxy 魔术）：
 * 通过 React 19 标准 useSyncExternalStore 向视图层广播不可变快照，
 * 严格按 sessionEpoch 与 instanceId 隔离退出/切号及关闭后迟到回调的写回。
 */
class TabsMemoryStore {
  private nextInstanceId = 1;
  private visitSeq = 1;
  private sessionEpoch = 0;
  private version = 0;
  private activeKey: string | null = null;
  private pendingRestoreKey: string | null = null;
  private liveTabs: readonly TabItem[] = [];
  private scrollContainer: HTMLElement | null = null;
  private scrollListenerCleanup: (() => void) | null = null;
  private readonly pageStates = new Map<string, StoredPageStateEntry>();
  private readonly scrollPositions = new Map<string, StoredScrollEntry>();
  private readonly submitLocks = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();
  private snapshot: TabsStoreSnapshot = { sessionEpoch: 0, tabs: [], version: 0 };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): TabsStoreSnapshot => this.snapshot;

  private emit(): void {
    this.version += 1;
    this.snapshot = {
      sessionEpoch: this.sessionEpoch,
      tabs: this.liveTabs,
      version: this.version,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  allocateInstanceId(): number {
    const id = this.nextInstanceId;
    this.nextInstanceId += 1;
    return id;
  }

  getLiveTabs(): readonly TabItem[] {
    return this.liveTabs;
  }

  setActiveKey(key: string): void {
    if (this.activeKey === null) {
      this.activeKey = key;
      return;
    }
    if (this.activeKey !== key) {
      // 新页恢复前，内容替换/加载造成的自动滚动不能覆盖该标签的历史位置。
      this.activeKey = key;
      this.pendingRestoreKey = key;
      this.visitSeq += 1;
      this.emit();
    }
  }

  getVisitSeq(): number {
    return this.visitSeq;
  }

  markScrollRestored(tabKey: string): void {
    if (this.pendingRestoreKey === tabKey) {
      this.pendingRestoreKey = null;
    }
  }

  /**
   * 绑定唯一主内容滚动容器 <main>，同时挂载被动 scroll 监听器：
   * 覆盖用户手动滚动、原生浏览器前进/后退与编程式 navigate() 离页，避免遗漏任何滚动变更。
   */
  setScrollContainer(el: HTMLElement | null): void {
    if (this.scrollContainer === el) {
      return;
    }
    this.scrollListenerCleanup?.();
    this.scrollListenerCleanup = null;
    this.scrollContainer = el;

    if (el) {
      const onScroll = () => {
        if (this.activeKey !== null) {
          this.saveScrollForActive(this.activeKey);
        }
      };
      el.addEventListener('scroll', onScroll, { passive: true });
      this.scrollListenerCleanup = () => {
        el.removeEventListener('scroll', onScroll);
      };
    }
  }

  getScrollContainer(): HTMLElement | null {
    return this.scrollContainer;
  }

  private clearAllData(): boolean {
    const hadData =
      this.liveTabs.length > 0 ||
      this.pageStates.size > 0 ||
      this.scrollPositions.size > 0 ||
      this.submitLocks.size > 0;
    this.liveTabs = [];
    this.pageStates.clear();
    this.scrollPositions.clear();
    this.submitLocks.clear();
    return hadData;
  }

  /**
   * 由路由与认证状态单向驱动同步：
   * - 认证世代变化或处于 unauthenticated 态时彻底清空全部标签、交互态、滚动与提交锁；
   * - 已认证状态下移除失权标签、刷新动态菜单标题，并将当前有权访问页面去重加入标签。
   */
  reconcile(options: {
    sessionEpoch: number;
    status: AuthStatus;
    isAuthenticated: boolean;
    activeMeta: ResolvedRouteMeta;
    activeFullPath: string;
    registry: ModuleRegistry;
    displayMenus?: readonly AuthMenuNode[];
    menusLocale?: SupportedLocale | null;
    locale: SupportedLocale;
    hasPermission: (code?: string) => boolean;
  }): void {
    let changed = false;

    if (this.sessionEpoch !== options.sessionEpoch) {
      this.sessionEpoch = options.sessionEpoch;
      this.clearAllData();
      changed = true;
    }

    if (options.status === 'unauthenticated') {
      if (this.clearAllData()) {
        changed = true;
      }
      if (changed) {
        this.emit();
      }
      return;
    }

    if (options.status !== 'authenticated' || !options.isAuthenticated) {
      // hydrating / error (5xx 可重试) 态不误销毁已有标签，待恢复完成后衔接
      if (changed) {
        this.emit();
      }
      return;
    }

    const retained: TabItem[] = [];
    for (const tab of this.liveTabs) {
      if (tab.permission && !options.hasPermission(tab.permission)) {
        this.pageStates.delete(tab.key);
        this.scrollPositions.delete(tab.key);
        this.submitLocks.delete(tab.key);
        changed = true;
        continue;
      }

      const freshMeta = resolveRouteMeta({
        pathname: tab.key,
        registry: options.registry,
        displayMenus: options.displayMenus,
        menusLocale: options.menusLocale,
        locale: options.locale,
        isAuthenticated: true,
        hasPermission: options.hasPermission,
      });
      if (freshMeta.title !== tab.title || (freshMeta.icon ?? null) !== (tab.icon ?? null)) {
        retained.push({ ...tab, title: freshMeta.title, icon: freshMeta.icon ?? null });
        changed = true;
      } else {
        retained.push(tab);
      }
    }

    if (options.activeMeta.kind === 'dashboard' || options.activeMeta.kind === 'protected') {
      const existingIdx = retained.findIndex(
        (item) => item.key === options.activeMeta.normalizedPath
      );
      if (existingIdx >= 0) {
        const existing = retained[existingIdx];
        if (
          existing &&
          (existing.fullPath !== options.activeFullPath ||
            existing.title !== options.activeMeta.title ||
            (existing.icon ?? null) !== (options.activeMeta.icon ?? null))
        ) {
          retained[existingIdx] = {
            ...existing,
            fullPath: options.activeFullPath,
            title: options.activeMeta.title,
            icon: options.activeMeta.icon ?? null,
          };
          changed = true;
        }
      } else {
        retained.push({
          key: options.activeMeta.normalizedPath,
          fullPath: options.activeFullPath,
          title: options.activeMeta.title,
          icon: options.activeMeta.icon ?? null,
          instanceId: this.allocateInstanceId(),
          permission: options.activeMeta.permission,
        });
        changed = true;
      }
    }

    if (changed) {
      this.liveTabs = retained;
      this.emit();
    }
  }

  replaceTabs(nextTabs: readonly TabItem[], releasedKeys: readonly string[]): void {
    for (const key of releasedKeys) {
      this.pageStates.delete(key);
      this.scrollPositions.delete(key);
      this.submitLocks.delete(key);
    }
    this.liveTabs = nextTabs;
    this.emit();
  }

  isLocked(tabKey: string): boolean {
    const locks = this.submitLocks.get(tabKey);
    return locks !== undefined && locks.size > 0;
  }

  addLock(tabKey: string, lockId: string): void {
    let locks = this.submitLocks.get(tabKey);
    if (!locks) {
      locks = new Set<string>();
      this.submitLocks.set(tabKey, locks);
    }
    locks.add(lockId);
  }

  removeLock(tabKey: string, lockId: string): void {
    const locks = this.submitLocks.get(tabKey);
    if (!locks) {
      return;
    }
    locks.delete(lockId);
    if (locks.size === 0) {
      this.submitLocks.delete(tabKey);
    }
  }

  captureScrollPosition(tabKey: string): StoredScrollEntry | null {
    if (this.pendingRestoreKey === tabKey) {
      return null;
    }
    const container = this.scrollContainer;
    const currentTab = this.liveTabs.find((item) => item.key === tabKey);
    if (!container || !currentTab) {
      return null;
    }
    return {
      instanceId: currentTab.instanceId,
      sessionEpoch: this.sessionEpoch,
      top: Math.max(0, container.scrollTop),
    };
  }

  saveCapturedScrollPosition(tabKey: string, entry: StoredScrollEntry): void {
    const tab = this.liveTabs.find((item) => item.key === tabKey);
    if (entry.sessionEpoch !== this.sessionEpoch || tab?.instanceId !== entry.instanceId) {
      return;
    }
    this.scrollPositions.set(tabKey, entry);
  }

  saveScrollForActive(tabKey: string): void {
    const entry = this.captureScrollPosition(tabKey);
    if (entry) {
      this.saveCapturedScrollPosition(tabKey, entry);
    }
  }

  readScroll(tabKey: string, instanceId: number): number | undefined {
    const entry = this.scrollPositions.get(tabKey);
    if (!entry || entry.instanceId !== instanceId || entry.sessionEpoch !== this.sessionEpoch) {
      return undefined;
    }
    return entry.top;
  }

  readPageState<T>(tabKey: string, instanceId: number): T | undefined {
    const entry = this.pageStates.get(tabKey);
    if (!entry || entry.instanceId !== instanceId || entry.sessionEpoch !== this.sessionEpoch) {
      return undefined;
    }
    return entry.state as T;
  }

  writePageState<T>(tabKey: string, instanceId: number, expectedEpoch: number, value: T): void {
    if (expectedEpoch !== this.sessionEpoch) {
      return;
    }
    const liveTab = this.liveTabs.find((item) => item.key === tabKey);
    if (!liveTab || liveTab.instanceId !== instanceId) {
      // 已关闭标签或失效实例的迟到回调一律丢弃，严禁复活旧状态或污染新实例
      return;
    }
    this.pageStates.set(tabKey, {
      instanceId,
      sessionEpoch: expectedEpoch,
      state: value,
    });
    this.emit();
  }
}

interface RouteScrollSnapshotProps {
  readonly activeKey: string;
  readonly store: TabsMemoryStore;
  readonly children: ReactNode;
}

/** 在 React 替换路由 DOM 前读取旧页位置，覆盖原生历史导航和直接 navigate。 */
class RouteScrollSnapshot extends Component<RouteScrollSnapshotProps, object, StoredScrollEntry | null> {
  getSnapshotBeforeUpdate(prevProps: Readonly<RouteScrollSnapshotProps>): StoredScrollEntry | null {
    return prevProps.activeKey !== this.props.activeKey
      ? this.props.store.captureScrollPosition(prevProps.activeKey)
      : null;
  }

  componentDidUpdate(
    prevProps: Readonly<RouteScrollSnapshotProps>,
    _prevState: Readonly<object>,
    snapshot: StoredScrollEntry | null
  ): void {
    if (snapshot) {
      this.props.store.saveCapturedScrollPosition(prevProps.activeKey, snapshot);
    }
  }

  render(): ReactNode {
    return this.props.children;
  }
}

export interface TabsContextValue {
  readonly tabs: readonly TabItem[];
  readonly activeKey: string;
  readonly activeMeta: ResolvedRouteMeta;
  readonly activeInstanceId: number | null;
  readonly visitSeq: number;
  readonly sessionEpoch: number;
  readonly storeVersion: number;
  /** 绑定 AdminLayout 唯一主内容滚动容器 <main>。 */
  bindScrollContainer: (el: HTMLElement | null) => void;
  getScrollContainer: () => HTMLElement | null;
  /** 判定当前活动标签或指定标签是否存在活跃提交锁。 */
  isTabLocked: (tabKey?: string) => boolean;
  /** 登记指定标签的活跃提交锁，返回释放函数。 */
  registerSubmitLock: (tabKey: string, lockId: string) => () => void;
  /** 受提交锁保护的站内导航（侧边栏、面包屑与标签栏统一复用）。 */
  navigateGuarded: (to: string, options?: { replace?: boolean }) => boolean;
  /** 供原生 <Link onClick> 拦截器调用：提交锁生效时阻止默认跳转，未锁时先保存当前滚动位置。 */
  handleGuardedLinkClick: (event: React.MouseEvent<HTMLElement>, targetPath: string) => void;
  activateTab: (tabKey: string) => void;
  closeTab: (tabKey: string) => void;
  closeOtherTabs: (keepTabKey: string) => void;
  closeAllTabs: () => void;
  saveCurrentScrollPosition: () => void;
  readPageState: <T>(tabKey: string, instanceId: number) => T | undefined;
  writePageState: <T>(
    tabKey: string,
    instanceId: number,
    expectedEpoch: number,
    value: T
  ) => void;
  readScrollPosition: (tabKey: string, instanceId: number) => number | undefined;
  markScrollRestored: (tabKey: string) => void;
}

const TabsContext = createContext<TabsContextValue | null>(null);

const getSubmitLockToastMessage = (): string => i18n.t('common:tabs.leaveBlocked');

function buildFullPath(pathname: string, search: string, hash: string): string {
  const normalized = normalizeRoutePath(pathname);
  return `${normalized}${search}${hash}`;
}

function extractNormalizedPathname(to: string): string {
  const withoutHash = to.split('#')[0] ?? to;
  const withoutQuery = withoutHash.split('?')[0] ?? withoutHash;
  return normalizeRoutePath(withoutQuery);
}

/**
 * 后台多标签、页面交互态与文档标题统一协调 Provider：
 * - 挂载于 AuthProvider 之下、Routes 之上：退出/401/切号随 sessionEpoch 变更立即清空，
 *   刷新或 5xx 临时恢复错误不误丢已有标签态；
 * - 仅保存在当前应用实例内存中（零 localStorage 持久化），刷新仅按当前地址初始化单个标签；
 * - 唯一负责更新浏览器 document.title（纯页面名无后缀），避免卸载页面或迟到回调竞争；
 * - 通过 scroll 监听与 DOM 替换前快照保存滚动，覆盖原生历史与编程式导航，并保护加载期间的恢复目标。
 */
export function TabsProvider({
  registry,
  children,
}: {
  readonly registry: ModuleRegistry;
  readonly children: ReactNode;
}) {
  const { locale } = useLocale();
  const { status, user, menusLocale, isAuthenticated, sessionEpoch, hasPermission } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [store] = useState<TabsMemoryStore>(() => new TabsMemoryStore());
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  // 整棵导航展示树统一解析（供多标签与 document.title 消费，与侧边栏、面包屑、全局搜索完全同源）
  const displayMenus = useMemo(
    () =>
      resolveDisplayNavigationTree({
        menus: user?.menus,
        menusLocale,
        currentLocale: locale,
        registry,
      }),
    [user?.menus, menusLocale, locale, registry]
  );

  const activeMeta = useMemo(
    () =>
      resolveRouteMeta({
        pathname: location.pathname,
        registry,
        displayMenus,
        menusLocale,
        locale,
        isAuthenticated,
        hasPermission,
      }),
    [location.pathname, registry, displayMenus, menusLocale, locale, isAuthenticated, hasPermission]
  );

  const activeKey = activeMeta.normalizedPath;
  const activeFullPath = buildFullPath(location.pathname, location.search, location.hash);

  // 未认证态或认证世代切换瞬间，视图上立即归零，绝不残留上个会话的标签
  const tabs = useMemo<readonly TabItem[]>(
    () =>
      status === 'unauthenticated' || snapshot.sessionEpoch !== sessionEpoch
        ? []
        : snapshot.tabs,
    [status, snapshot.sessionEpoch, snapshot.tabs, sessionEpoch]
  );

  // 1. DOM 替换完成后同步活动路径；旧页位置已由 RouteScrollSnapshot 在替换前读取。
  useLayoutEffect(() => {
    store.setActiveKey(activeKey);
  }, [store, activeKey]);

  // 2. 单向由路由、认证与语言状态同步标签仓库
  useEffect(() => {
    store.reconcile({
      sessionEpoch,
      status,
      isAuthenticated,
      activeMeta,
      activeFullPath,
      registry,
      displayMenus,
      menusLocale,
      locale,
      hasPermission,
    });
  }, [
    store,
    sessionEpoch,
    status,
    isAuthenticated,
    activeMeta,
    activeFullPath,
    registry,
    displayMenus,
    menusLocale,
    locale,
    hasPermission,
  ]);

  // 3. 唯一活动路由文档标题协调器（纯页面名，不拼接系统名后缀；hydrating/error 态保持原值不闪烁）
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    if (activeMeta.kind === 'public') {
      document.title = activeMeta.title;
      return;
    }
    if (status === 'hydrating' || status === 'error') {
      return;
    }
    if (status === 'unauthenticated') {
      document.title = resolveSpecialPageTitle('login', locale);
      return;
    }
    document.title = activeMeta.title;
  }, [activeMeta, status, locale]);

  const activeTab = useMemo(
    () => tabs.find((item) => item.key === activeKey) ?? null,
    [tabs, activeKey]
  );

  const bindScrollContainer = useCallback(
    (el: HTMLElement | null) => {
      store.setScrollContainer(el);
    },
    [store]
  );

  const getScrollContainer = useCallback(() => store.getScrollContainer(), [store]);

  const saveCurrentScrollPosition = useCallback(() => {
    store.saveScrollForActive(activeKey);
  }, [store, activeKey]);

  const isTabLocked = useCallback(
    (tabKey?: string): boolean => store.isLocked(tabKey ?? activeKey),
    [store, activeKey]
  );

  const registerSubmitLock = useCallback(
    (tabKey: string, lockId: string) => {
      store.addLock(tabKey, lockId);
      return () => {
        store.removeLock(tabKey, lockId);
      };
    },
    [store]
  );

  const navigateGuarded = useCallback(
    (to: string, options?: { replace?: boolean }): boolean => {
      const targetKey = extractNormalizedPathname(to);
      if (targetKey !== activeKey && store.isLocked(activeKey)) {
        notify.warning(getSubmitLockToastMessage());
        return false;
      }

      if (targetKey !== activeKey) {
        store.saveScrollForActive(activeKey);
      }
      void navigate(to, options);
      return true;
    },
    [store, activeKey, navigate]
  );

  const handleGuardedLinkClick = useCallback(
    (event: React.MouseEvent<HTMLElement>, targetPath: string) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const targetKey = extractNormalizedPathname(targetPath);
      if (targetKey !== activeKey && store.isLocked(activeKey)) {
        event.preventDefault();
        notify.warning(getSubmitLockToastMessage());
        return;
      }
      if (targetKey !== activeKey) {
        store.saveScrollForActive(activeKey);
      }
    },
    [store, activeKey]
  );

  const activateTab = useCallback(
    (tabKey: string) => {
      const target = store.getLiveTabs().find((item) => item.key === tabKey);
      if (!target) {
        return;
      }
      navigateGuarded(target.fullPath);
    },
    [store, navigateGuarded]
  );

  const closeTab = useCallback(
    (tabKey: string) => {
      const currentTabs = store.getLiveTabs();
      const idx = currentTabs.findIndex((item) => item.key === tabKey);
      if (idx < 0) {
        return;
      }

      const closingActive = tabKey === activeKey;
      if (closingActive && store.isLocked(activeKey)) {
        notify.warning(getSubmitLockToastMessage());
        return;
      }

      const nextTabs = currentTabs.filter((item) => item.key !== tabKey);
      if (!closingActive) {
        store.replaceTabs(nextTabs, [tabKey]);
        return;
      }

      // 优先激活左侧相邻标签，无左侧激活右侧；关闭最后一个标签进入「控制台」
      const fallbackTab = nextTabs[idx - 1] ?? nextTabs[idx] ?? null;
      const nextTarget = fallbackTab ? fallbackTab.fullPath : '/';
      if (nextTarget === activeKey && nextTabs.length === 0) {
        const freshDashboard: TabItem = {
          key: '/',
          fullPath: '/',
          title: resolveSpecialPageTitle('dashboard', locale),
          icon: PAGE_ICON_DASHBOARD,
          instanceId: store.allocateInstanceId(),
        };
        store.replaceTabs([freshDashboard], [tabKey]);
      } else {
        store.replaceTabs(nextTabs, [tabKey]);
      }
      void navigate(nextTarget, { replace: true });
    },
    [store, activeKey, navigate, locale]
  );

  const closeOtherTabs = useCallback(
    (keepTabKey: string) => {
      const currentTabs = store.getLiveTabs();
      const kept = currentTabs.find((item) => item.key === keepTabKey);
      if (!kept) {
        return;
      }

      const closingActive = keepTabKey !== activeKey;
      if (closingActive && store.isLocked(activeKey)) {
        notify.warning(getSubmitLockToastMessage());
        return;
      }

      const releasedKeys = currentTabs
        .filter((tab) => tab.key !== keepTabKey)
        .map((tab) => tab.key);
      store.replaceTabs([kept], releasedKeys);

      if (closingActive) {
        void navigate(kept.fullPath, { replace: true });
      }
    },
    [store, activeKey, navigate]
  );

  const closeAllTabs = useCallback(() => {
    if (store.isLocked(activeKey)) {
      notify.warning(getSubmitLockToastMessage());
      return;
    }

    const releasedKeys = store.getLiveTabs().map((tab) => tab.key);
    const dashboardTab: TabItem = {
      key: '/',
      fullPath: '/',
      title: resolveSpecialPageTitle('dashboard', locale),
      icon: PAGE_ICON_DASHBOARD,
      instanceId: store.allocateInstanceId(),
    };
    store.replaceTabs([dashboardTab], releasedKeys);
    void navigate('/', { replace: true });
  }, [store, activeKey, navigate, locale]);

  const readPageState = useCallback(
    <T,>(tabKey: string, instanceId: number): T | undefined =>
      store.readPageState<T>(tabKey, instanceId),
    [store]
  );

  const writePageState = useCallback(
    <T,>(tabKey: string, instanceId: number, expectedEpoch: number, value: T) => {
      store.writePageState(tabKey, instanceId, expectedEpoch, value);
    },
    [store]
  );

  const readScrollPosition = useCallback(
    (tabKey: string, instanceId: number): number | undefined =>
      store.readScroll(tabKey, instanceId),
    [store]
  );

  const markScrollRestored = useCallback(
    (tabKey: string) => {
      store.markScrollRestored(tabKey);
    },
    [store]
  );

  const visitSeq = store.getVisitSeq();

  const value = useMemo<TabsContextValue>(
    () => ({
      tabs,
      activeKey,
      activeMeta,
      activeInstanceId: activeTab?.instanceId ?? null,
      visitSeq,
      sessionEpoch,
      storeVersion: snapshot.version,
      bindScrollContainer,
      getScrollContainer,
      isTabLocked,
      registerSubmitLock,
      navigateGuarded,
      handleGuardedLinkClick,
      activateTab,
      closeTab,
      closeOtherTabs,
      closeAllTabs,
      saveCurrentScrollPosition,
      readPageState,
      writePageState,
      readScrollPosition,
      markScrollRestored,
    }),
    [
      tabs,
      activeKey,
      activeMeta,
      activeTab?.instanceId,
      visitSeq,
      sessionEpoch,
      snapshot.version,
      bindScrollContainer,
      getScrollContainer,
      isTabLocked,
      registerSubmitLock,
      navigateGuarded,
      handleGuardedLinkClick,
      activateTab,
      closeTab,
      closeOtherTabs,
      closeAllTabs,
      saveCurrentScrollPosition,
      readPageState,
      writePageState,
      readScrollPosition,
      markScrollRestored,
    ]
  );

  return (
    <TabsContext.Provider value={value}>
      <RouteScrollSnapshot activeKey={activeKey} store={store}>
        {children}
      </RouteScrollSnapshot>
    </TabsContext.Provider>
  );
}

/** 读取可选的多标签上下文（在未包裹 TabsProvider 的独立页面单测中返回 null，保持优雅降级）。 */
export function useTabsOptional(): TabsContextValue | null {
  return useContext(TabsContext);
}

/**
 * 为当前页面绑定按标签实例隔离的轻量交互状态（如筛选草稿、已应用查询、排序、分页、树展开）：
 * - 返回已打开标签时同步读取已保存快照，避免先发默认查询再覆盖；
 * - 若在首帧标签实例尚未落位前已发生写入，实例就绪后自动补写进内存仓库；
 * - 写入时校验认证世代与标签实例存活，关闭后迟到回调不会复活旧状态。
 */
export function useTabPageState<T>(
  tabKey: string,
  createInitialState: () => T
): [T, (updater: T | ((prev: T) => T)) => void] {
  const tabsCtx = useTabsOptional();
  const readPageState = tabsCtx?.readPageState;
  const writePageState = tabsCtx?.writePageState;
  const normalizedKey = normalizeRoutePath(tabKey);

  const activeTab = tabsCtx?.tabs.find((item) => item.key === normalizedKey) ?? null;
  const instanceId = activeTab?.instanceId ?? null;
  const sessionEpoch = tabsCtx?.sessionEpoch ?? 0;

  const [fallbackState, setFallbackState] = useState<T>(createInitialState);
  const dirtyBeforeAttachRef = useRef(false);

  const storedState =
    readPageState && instanceId !== null ? readPageState<T>(normalizedKey, instanceId) : undefined;

  const currentValue = storedState !== undefined ? storedState : fallbackState;

  const currentValueRef = useRef<T>(currentValue);
  useEffect(() => {
    currentValueRef.current = currentValue;
  }, [currentValue]);

  // 补写首帧 instanceId 尚未分配前产生的本地变更到内存仓库
  useEffect(() => {
    if (
      !readPageState ||
      !writePageState ||
      instanceId === null ||
      !dirtyBeforeAttachRef.current
    ) {
      return;
    }
    if (readPageState<T>(normalizedKey, instanceId) === undefined) {
      writePageState(normalizedKey, instanceId, sessionEpoch, currentValueRef.current);
    }
    dirtyBeforeAttachRef.current = false;
  }, [readPageState, writePageState, normalizedKey, instanceId, sessionEpoch]);

  const setState = useCallback(
    (updater: T | ((prev: T) => T)) => {
      const prev =
        readPageState && instanceId !== null
          ? (readPageState<T>(normalizedKey, instanceId) ?? currentValueRef.current)
          : currentValueRef.current;
      const next = typeof updater === 'function' ? (updater as (p: T) => T)(prev) : updater;
      currentValueRef.current = next;

      if (writePageState && instanceId !== null) {
        dirtyBeforeAttachRef.current = false;
        writePageState(normalizedKey, instanceId, sessionEpoch, next);
      } else {
        dirtyBeforeAttachRef.current = true;
        setFallbackState(next);
      }
    },
    [readPageState, writePageState, normalizedKey, instanceId, sessionEpoch, setFallbackState]
  );

  return [currentValue, setState];
}

/**
 * 向当前页面所属标签登记提交锁：当 isLocked 为 true 时，标签栏、侧边栏与面包屑离页操作均会被拦截。
 */
export function useSubmitLock(isLocked: boolean, lockName = 'default'): void {
  const tabsCtx = useTabsOptional();
  const registerSubmitLock = tabsCtx?.registerSubmitLock;
  const tabKey = tabsCtx?.activeKey ?? null;

  useEffect(() => {
    if (!registerSubmitLock || !tabKey || !isLocked) {
      return;
    }
    return registerSubmitLock(tabKey, lockName);
  }, [registerSubmitLock, tabKey, isLocked, lockName]);
}

/**
 * 在当前页主内容就绪后，将 AdminLayout 的唯一滚动容器 <main> 单次恢复到该标签的滚动位置：
 * - 首次进入（无保存记录）与保存值为 0 均显式归零，杜绝复用同一个 <main> 时继承上一页滚动位置；
 * - 仅在真正找到容器并完成 scrollTop 写入后标记已恢复，完全兼容开发期 React.StrictMode 双重挂载取消首次 rAF；
 * - 钳制在当前有效可滚动范围 [0, scrollHeight - clientHeight]，恢复一次后不再干预用户后续滚动。
 */
export function useRestoreTabScroll(tabKey: string, isContentReady: boolean): void {
  const tabsCtx = useTabsOptional();
  const readScrollPosition = tabsCtx?.readScrollPosition;
  const getScrollContainer = tabsCtx?.getScrollContainer;
  const markScrollRestored = tabsCtx?.markScrollRestored;
  const visitSeq = tabsCtx?.visitSeq ?? 0;
  const normalizedKey = normalizeRoutePath(tabKey);
  const activeTab = tabsCtx?.tabs.find((item) => item.key === normalizedKey) ?? null;
  const instanceId = activeTab?.instanceId ?? null;
  const restoreToken = instanceId !== null ? `${String(visitSeq)}:${String(instanceId)}` : null;
  const restoredTokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      !readScrollPosition ||
      !getScrollContainer ||
      !markScrollRestored ||
      !isContentReady ||
      instanceId === null ||
      restoreToken === null
    ) {
      return;
    }
    if (restoredTokenRef.current === restoreToken) {
      return;
    }

    const savedTop = readScrollPosition(normalizedKey, instanceId);
    const desiredTop = savedTop ?? 0;

    const applyScroll = () => {
      const container = getScrollContainer();
      if (!container) {
        return;
      }
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      container.scrollTop = Math.min(Math.max(0, desiredTop), maxTop);
      markScrollRestored(normalizedKey);
      // 按 location.key + instanceId 标记本次进入已完成恢复：既防 StrictMode 取消首帧漏恢复，又防同组件快切后退/前进漏恢复
      restoredTokenRef.current = restoreToken;
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const rafId = window.requestAnimationFrame(applyScroll);
      return () => window.cancelAnimationFrame(rafId);
    }

    applyScroll();
  }, [
    readScrollPosition,
    getScrollContainer,
    markScrollRestored,
    isContentReady,
    instanceId,
    restoreToken,
    normalizedKey,
  ]);
}
