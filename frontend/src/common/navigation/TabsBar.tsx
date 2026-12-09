import { ChevronDown, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { MenuIcon } from '@/common/components/MenuIcon';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTabsOptional } from './TabsProvider';

/**
 * 紧凑无外框单行多标签导航栏：
 * - 去掉整个标签栏外围的矩形边框与背景条槽，直接轻盈融入主内容顶部以节省页面垂直空间；
 * - 保留每个标签按钮本身的清晰边框、text-sm 字号与左侧白名单页面图标（MenuIcon）；
 * - 保持独立标题按钮与相邻独立关闭按钮不嵌套，支持横向滚动与键盘方向键导航。
 */
export function TabsBar() {
  const tabsCtx = useTabsOptional();
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const tabs = tabsCtx?.tabs ?? [];
  const activeKey = tabsCtx?.activeKey ?? '/';

  // 活动标签变化时将其滚入可视区域
  useEffect(() => {
    const activeEl = tabRefs.current.get(activeKey);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeKey, tabs.length]);

  if (!tabsCtx || tabs.length === 0) {
    return null;
  }

  const activeExists = tabs.some((item) => item.key === activeKey);
  const canCloseOthers = activeExists && tabs.length > 1;

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (tabs.length <= 1) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const targetTab = tabs[nextIndex];
      if (targetTab) {
        tabRefs.current.get(targetTab.key)?.focus();
      }
    }
  };

  return (
    <div
      data-slot="admin-tabs-bar"
      className="flex shrink-0 items-center justify-between gap-2 px-6 pt-3 pb-1"
    >
      <div
        role="tablist"
        aria-label="已打开页面标签"
        className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto"
      >
        {tabs.map((tab, index) => {
          const isActive = tab.key === activeKey;
          return (
            <div
              key={`${tab.key}:${String(tab.instanceId)}`}
              data-active={isActive ? 'true' : 'false'}
              className={`group inline-flex shrink-0 items-center rounded-md border text-sm transition-colors ${
                isActive
                  ? 'border-border bg-background text-foreground shadow-2xs'
                  : 'border-border/60 bg-muted/40 text-muted-foreground hover:border-border hover:bg-muted/70 hover:text-foreground'
              }`}
            >
              <button
                ref={(el) => {
                  if (el) {
                    tabRefs.current.set(tab.key, el);
                  } else {
                    tabRefs.current.delete(tab.key);
                  }
                }}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                onClick={() => tabsCtx.activateTab(tab.key)}
                className="inline-flex max-w-52 items-center gap-1.5 truncate rounded-l-md py-1 pr-1.5 pl-2.5 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <MenuIcon
                  name={tab.icon}
                  className={`size-4 shrink-0 ${
                    isActive ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground'
                  }`}
                />
                <span className="truncate">{tab.title}</span>
              </button>
              <button
                type="button"
                aria-label={`关闭 ${tab.title}`}
                title={
                  isActive && tabsCtx.isTabLocked(tab.key)
                    ? '当前页面有操作正在提交，暂不可关闭'
                    : `关闭 ${tab.title}`
                }
                onClick={() => tabsCtx.closeTab(tab.key)}
                className="mr-1 inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground/80 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="标签操作"
              className="h-7 shrink-0 px-2 text-sm text-muted-foreground"
            />
          }
        >
          <span>操作</span>
          <ChevronDown className="ml-1 size-3.5" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={!activeExists}
            onClick={() => {
              if (activeExists) {
                tabsCtx.closeTab(activeKey);
              }
            }}
          >
            关闭当前
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canCloseOthers}
            onClick={() => {
              if (canCloseOthers) {
                tabsCtx.closeOtherTabs(activeKey);
              }
            }}
          >
            关闭其他
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => tabsCtx.closeAllTabs()}>关闭全部</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
