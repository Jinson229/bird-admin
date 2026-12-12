import { CornerDownLeft, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MenuIcon } from '@/common/components/MenuIcon';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import type { GlobalSearchGroup, GlobalSearchItem, GlobalSearchProvider } from './types';

export const GLOBAL_SEARCH_DIALOG_SLOT = 'global-search-dialog';

/** 判断当前浏览器是否运行在 macOS/iOS 生态，用于快捷键提示渲染 ⌘K 或 Ctrl K。 */
export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const source = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
  return /mac|iphone|ipad|ipod/i.test(source);
}

/**
 * 判断节点自身或其任意祖先是否处于关闭/隐藏态：
 * - 检查自身及祖先链的 hidden、data-closed、aria-hidden="true"、data-state="closed" 与 display:none；
 * - 检查节点自身继承后的计算样式 visibility:hidden，以及真实浏览器原生 checkVisibility()；
 * - 确保隐藏父容器内的残留弹窗不会误阻断 Ctrl+K。
 */
function isElementHiddenOrClosed(el: HTMLElement): boolean {
  const hasComputedStyle =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function';

  if (hasComputedStyle && window.getComputedStyle(el).visibility === 'hidden') {
    return true;
  }

  let current: HTMLElement | null = el;
  while (current !== null) {
    if (
      current.hasAttribute('hidden') ||
      current.hasAttribute('data-closed') ||
      current.getAttribute('aria-hidden') === 'true' ||
      current.getAttribute('data-state') === 'closed'
    ) {
      return true;
    }
    if (hasComputedStyle && window.getComputedStyle(current).display === 'none') {
      return true;
    }
    current = current.parentElement;
  }

  if (
    typeof el.checkVisibility === 'function' &&
    !el.checkVisibility({ checkVisibilityCSS: true })
  ) {
    return true;
  }

  return false;
}

/**
 * 检测 DOM 中是否存在其他实际处于打开且可见态的模态对话框（排除自身以及自身或祖先隐藏/关闭的残留节点），
 * 防止 Ctrl+K 在表单或高危确认弹窗打开时叠加唤出搜索面板，同时不被残留的已关闭节点误阻断。
 */
export function hasOpenExternalModalDialog(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }

  const candidates = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [role="alertdialog"]'
  );
  for (const el of candidates) {
    if (el.getAttribute('data-slot') === GLOBAL_SEARCH_DIALOG_SLOT) {
      continue;
    }
    if (isElementHiddenOrClosed(el)) {
      continue;
    }
    return true;
  }

  return false;
}

export interface GlobalSearchDialogProps {
  readonly open: boolean;
  readonly sessionEpoch: number;
  readonly providers: readonly GlobalSearchProvider[];
  readonly onOpenChange: (open: boolean) => void;
  /** 选择条目执行前再次校验权限与当前可见菜单集合（防面板打开期间权限被刷新撤销）。 */
  readonly canSelectPath: (path: string) => boolean;
  /** 受提交锁保护的导航回调：返回 true 表示导航放行并关闭弹窗，返回 false 表示被提交锁拦截。 */
  readonly onSelectPath: (path: string) => boolean;
}

interface GlobalSearchDialogBodyProps {
  readonly providers: readonly GlobalSearchProvider[];
  readonly canSelectPath: (path: string) => boolean;
  readonly onSelectPath: (path: string) => boolean;
  readonly onCloseByCancel: () => void;
  readonly onCloseByNavigation: () => void;
}

/**
 * 仅在搜索面板打开期间挂载的内容体：
 * 关闭即卸载自然重置输入草稿与高亮偏好（无论由 Esc、遮罩还是外部 Ctrl+K 触发关闭，零残留草稿）。
 */
function GlobalSearchDialogBody({
  providers,
  canSelectPath,
  onSelectPath,
  onCloseByCancel,
  onCloseByNavigation,
}: GlobalSearchDialogBodyProps) {
  const [query, setQuery] = useState('');
  const [preferredId, setPreferredId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);

  const groups = useMemo<readonly GlobalSearchGroup[]>(() => {
    const result: GlobalSearchGroup[] = [];
    for (const provider of providers) {
      const matched = provider.search(query);
      if (matched.length > 0) {
        result.push({
          providerId: provider.id,
          label: provider.label,
          items: matched,
        });
      }
    }
    return result;
  }, [providers, query]);

  const flatItems = useMemo<readonly GlobalSearchItem[]>(() => {
    const list: GlobalSearchItem[] = [];
    for (const group of groups) {
      for (const item of group.items) {
        list.push(item);
      }
    }
    return list;
  }, [groups]);

  // 渲染期派生有效高亮索引：原高亮项仍存在则保位，菜单缩减或改词后自动安全夹紧至 0 或 -1
  const effectiveIndex = useMemo(() => {
    if (flatItems.length === 0) {
      return -1;
    }
    if (preferredId !== null) {
      const idx = flatItems.findIndex((item) => item.id === preferredId);
      if (idx >= 0) {
        return idx;
      }
    }
    return 0;
  }, [flatItems, preferredId]);

  const activeItem = effectiveIndex >= 0 ? (flatItems[effectiveIndex] ?? null) : null;
  const activeOptionId = activeItem
    ? `global-search-opt-${encodeURIComponent(activeItem.id)}`
    : undefined;

  // 挂载即聚焦搜索框
  useEffect(() => {
    const focusInput = () => {
      inputRef.current?.focus();
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const rafId = window.requestAnimationFrame(focusInput);
      return () => window.cancelAnimationFrame(rafId);
    }
    focusInput();
    return undefined;
  }, []);

  // 高亮项变化时将其滚入独立结果滚动容器可视区
  useEffect(() => {
    if (!activeItem) {
      return;
    }
    const activeEl = listboxRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeItem]);

  const executeSelection = (item: GlobalSearchItem | null) => {
    if (!item) {
      return;
    }
    // 选中前二次确认权限与当前可见菜单集合，防止面板打开期间权限撤销后仍跳转
    if (!canSelectPath(item.path)) {
      return;
    }
    const allowed = onSelectPath(item.path);
    if (allowed) {
      onCloseByNavigation();
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // 输入法组合态下跳过全部自定义导航与回车拦截，绝不干扰中文选词
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      onCloseByCancel();
      return;
    }

    if (flatItems.length === 0) {
      if (event.key === 'Enter') {
        event.preventDefault();
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIdx = (effectiveIndex + 1) % flatItems.length;
      const nextItem = flatItems[nextIdx];
      if (nextItem) {
        setPreferredId(nextItem.id);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prevIdx = (effectiveIndex - 1 + flatItems.length) % flatItems.length;
      const prevItem = flatItems[prevIdx];
      if (prevItem) {
        setPreferredId(prevItem.id);
      }
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      const firstItem = flatItems[0];
      if (firstItem) {
        setPreferredId(firstItem.id);
      }
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      const lastItem = flatItems[flatItems.length - 1];
      if (lastItem) {
        setPreferredId(lastItem.id);
      }
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      executeSelection(activeItem);
    }
  };

  return (
    <>
      {/* 固定顶部搜索输入栏 */}
      <div className="flex shrink-0 items-center gap-2 border-b px-3.5 py-2.5">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="搜索菜单输入框"
          aria-expanded="true"
          aria-controls="global-search-listbox"
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          placeholder="搜索菜单名称、目录或路径..."
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPreferredId(null);
          }}
          onKeyDown={handleInputKeyDown}
          className="h-7 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        {query !== '' ? (
          <button
            type="button"
            aria-label="清空搜索关键词"
            onClick={() => {
              setQuery('');
              setPreferredId(null);
              inputRef.current?.focus();
            }}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <kbd className="hidden shrink-0 rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline-block">
          Esc
        </kbd>
      </div>

      {/* 独立纵向滚动的结果列表区 */}
      <div
        ref={listboxRef}
        id="global-search-listbox"
        role="listbox"
        aria-label="菜单搜索结果"
        data-slot="global-search-results"
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {flatItems.length === 0 ? (
          <div role="status" className="py-10 text-center text-sm text-muted-foreground">
            未找到匹配的菜单
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.providerId} className="space-y-1">
              <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                {group.label}
              </div>
              {group.items.map((item) => {
                const isActive = activeItem?.id === item.id;
                const optionId = `global-search-opt-${encodeURIComponent(item.id)}`;
                return (
                  <button
                    key={item.id}
                    id={optionId}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setPreferredId(item.id)}
                    onClick={() => executeSelection(item)}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors outline-none ${
                      isActive
                        ? 'bg-accent text-accent-foreground'
                        : 'text-foreground hover:bg-accent/60'
                    }`}
                  >
                    <MenuIcon
                      name={item.icon}
                      className={`size-4 shrink-0 ${
                        isActive ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{item.title}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {item.breadcrumb}
                      </div>
                    </div>
                    {isActive ? (
                      <CornerDownLeft
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* 固定底部操作提示栏 */}
      <div className="flex shrink-0 items-center justify-between border-t bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground">
        <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
        <span>共 {flatItems.length} 项</span>
      </div>
    </>
  );
}

/**
 * 居中全局命令搜索面板：
 * - 限定视口最大高度（max-h-[min(75vh,560px)]），固定顶部输入栏与底部提示栏，结果列表区独立纵向滚动；
 * - 内部内容体仅在 open 期间挂载，确保无论通过 Esc、遮罩还是外部 Ctrl+K 关闭均彻底清空输入草稿；
 * - 外层统一追踪每次打开前的焦点元素，非导航关闭后精准恢复焦点（即使前一次曾通过导航关闭亦不受影响）。
 */
export function GlobalSearchDialog({
  open,
  sessionEpoch,
  providers,
  onOpenChange,
  canSelectPath,
  onSelectPath,
}: GlobalSearchDialogProps) {
  const restoreFocusElRef = useRef<HTMLElement | null>(null);
  const closedByNavigationRef = useRef(false);
  const wasOpenRef = useRef(false);

  // 严格跟随受控 open 跳变管理焦点保存与恢复，不依赖 onOpenChange 是否被外部快捷键绕过
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      closedByNavigationRef.current = false;
      const active = document.activeElement;
      restoreFocusElRef.current =
        active instanceof HTMLElement && active !== document.body ? active : null;
    } else if (!open && wasOpenRef.current) {
      if (!closedByNavigationRef.current) {
        const target = restoreFocusElRef.current;
        if (target && target.isConnected) {
          target.focus();
        }
      }
      restoreFocusElRef.current = null;
      closedByNavigationRef.current = false;
    }
    wasOpenRef.current = open;
  }, [open]);

  const handleCloseByCancel = useCallback(() => {
    closedByNavigationRef.current = false;
    onOpenChange(false);
  }, [onOpenChange]);

  const handleCloseByNavigation = useCallback(() => {
    closedByNavigationRef.current = true;
    onOpenChange(false);
  }, [onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot={GLOBAL_SEARCH_DIALOG_SLOT}
        showCloseButton={false}
        className="flex max-h-[min(75vh,560px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
      >
        <DialogTitle className="sr-only">全局菜单搜索</DialogTitle>
        <DialogDescription className="sr-only">
          输入菜单名称、目录或路径快速跳转目标页面
        </DialogDescription>

        {open ? (
          <GlobalSearchDialogBody
            key={sessionEpoch}
            providers={providers}
            canSelectPath={canSelectPath}
            onSelectPath={onSelectPath}
            onCloseByCancel={handleCloseByCancel}
            onCloseByNavigation={handleCloseByNavigation}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
