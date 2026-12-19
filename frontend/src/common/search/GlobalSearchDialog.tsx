import { CornerDownLeft, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MenuIcon } from '@/common/components/MenuIcon';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { InputGroupButton } from '@/components/ui/input-group';
import { Kbd } from '@/components/ui/kbd';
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
 * 仅在搜索面板打开期间挂载的内容体（基于 shadcn/ui Command + InputGroupButton + Kbd）：
 * 关闭即卸载自然重置输入草稿与高亮偏好（无论由 Esc、遮罩还是外部 Ctrl+K 触发关闭，零残留草稿）。
 */
function GlobalSearchDialogBody({
  providers,
  canSelectPath,
  onSelectPath,
  onCloseByCancel,
  onCloseByNavigation,
}: GlobalSearchDialogBodyProps) {
  const { t } = useTranslation('common');
  const [query, setQuery] = useState('');
  const commandRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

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

  // 候选列表因权限/菜单动态刷新缩减导致原高亮项被移除时，自动将 cmdk 高亮安全夹紧回首项
  useEffect(() => {
    const root = commandRef.current;
    if (!root || flatItems.length === 0) {
      return;
    }
    if (!root.querySelector('[cmdk-item][aria-selected="true"]')) {
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    }
  }, [flatItems]);

  const executeSelection = (item: GlobalSearchItem) => {
    // 选中前二次确认权限与当前可见菜单集合，防止面板打开期间权限撤销后仍跳转
    if (!canSelectPath(item.path)) {
      return;
    }
    const allowed = onSelectPath(item.path);
    if (allowed) {
      onCloseByNavigation();
    }
  };

  return (
    <Command
      ref={commandRef}
      label={t('search.inputAria')}
      shouldFilter={false}
      loop
      vimBindings={false}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          onCloseByCancel();
        }
      }}
      className="min-h-0 flex-1 rounded-none! bg-transparent p-0"
    >
      <CommandInput
        ref={inputRef}
        aria-label={t('search.inputAria')}
        placeholder={t('search.inputPlaceholder')}
        value={query}
        onValueChange={setQuery}
        endAddon={
          <div className="flex items-center gap-1">
            {query !== '' ? (
              <InputGroupButton
                size="icon-xs"
                aria-label={t('search.clearKeywordAria')}
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <X className="size-3.5" aria-hidden="true" />
              </InputGroupButton>
            ) : null}
            <Kbd className="hidden sm:inline-flex">Esc</Kbd>
          </div>
        }
      />

      <CommandList
        label={t('search.resultsAria')}
        data-slot="global-search-results"
        className="min-h-0 max-h-none flex-1 overflow-y-auto p-1"
      >
        <CommandEmpty className="py-10 text-muted-foreground">
          <span role="status">{t('search.empty')}</span>
        </CommandEmpty>

        {groups.map((group) => (
          <CommandGroup key={group.providerId} heading={group.label}>
            {group.items.map((item) => (
              <CommandItem
                key={item.id}
                value={item.id}
                onSelect={() => executeSelection(item)}
                className="gap-2.5 px-2.5 py-2"
              >
                <MenuIcon
                  name={item.icon}
                  className="size-4 shrink-0 text-muted-foreground group-data-selected/command-item:text-primary"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{item.title}</div>
                  <div className="truncate text-xs text-muted-foreground">{item.breadcrumb}</div>
                </div>
                <CommandShortcut>
                  <CornerDownLeft
                    className="size-3.5 opacity-0 group-data-selected/command-item:opacity-100"
                    aria-hidden="true"
                  />
                </CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>

      <div className="flex shrink-0 items-center justify-between border-t bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground">
        <span>{t('search.footerHints')}</span>
        <span>{t('search.footerTotal', { count: flatItems.length })}</span>
      </div>
    </Command>
  );
}

/**
 * 居中全局命令搜索面板（基于 shadcn/ui Dialog + Command + Kbd）：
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
  const { t } = useTranslation('common');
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
        <DialogTitle className="sr-only">{t('search.dialogTitle')}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('search.dialogDescription')}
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
