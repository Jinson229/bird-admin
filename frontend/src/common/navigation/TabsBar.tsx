import { cn } from 'cn';
import { ChevronDown, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MenuIcon } from '@/common/components/MenuIcon';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabsOptional } from './TabsProvider';

/**
 * 紧凑无外框单行多标签导航栏（基于 shadcn/ui Base UI Tabs + Button + DropdownMenu）：
 * - 去掉整个标签栏外围的矩形边框与背景条槽，直接轻盈融入主内容顶部以节省页面垂直空间；
 * - 由 Base UI Tabs 原语统一承接 tablist/tab 语义、roving tabIndex 与方向键/Home/End 键盘导航；
 * - 保持独立标签按钮与相邻独立关闭按钮不嵌套，支持横向滚动与活动标签自动滚入可视区。
 */
export function TabsBar() {
  const { t } = useTranslation('common');
  const tabsCtx = useTabsOptional();
  const tabRefs = useRef<Map<string, HTMLElement>>(new Map());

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

  return (
    <div
      data-slot="admin-tabs-bar"
      className="flex shrink-0 items-center justify-between gap-2 px-6 pt-3 pb-1"
    >
      <Tabs
        value={activeKey}
        onValueChange={(nextKey) => {
          if (typeof nextKey === 'string') {
            tabsCtx.activateTab(nextKey);
          }
        }}
        className="min-w-0 flex-1"
      >
        <TabsList
          variant="line"
          aria-label={t('tabs.listLabel')}
          className="h-auto w-full min-w-0 flex-nowrap justify-start gap-1.5 overflow-x-auto bg-transparent p-0"
        >
          {tabs.map((tab) => {
            const isActive = tab.key === activeKey;
            return (
              <div
                key={`${tab.key}:${String(tab.instanceId)}`}
                data-active={isActive ? 'true' : 'false'}
                className={cn(
                  'group inline-flex shrink-0 items-center rounded-md border text-sm transition-colors',
                  isActive
                    ? 'border-border bg-background text-foreground shadow-2xs'
                    : 'border-border/60 bg-muted/40 text-muted-foreground hover:border-border hover:bg-muted/70 hover:text-foreground'
                )}
              >
                <TabsTrigger
                  ref={(el) => {
                    if (el) {
                      tabRefs.current.set(tab.key, el);
                    } else {
                      tabRefs.current.delete(tab.key);
                    }
                  }}
                  value={tab.key}
                  className="h-auto max-w-52 flex-none justify-start gap-1.5 truncate rounded-none rounded-l-md border-0 py-1 pr-1.5 pl-2.5 text-left font-medium text-inherit shadow-none after:hidden hover:text-inherit data-active:bg-transparent data-active:text-inherit data-active:shadow-none dark:data-active:bg-transparent"
                >
                  <MenuIcon
                    name={tab.icon}
                    className={cn(
                      'size-4 shrink-0',
                      isActive ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground'
                    )}
                  />
                  <span className="truncate">{tab.title}</span>
                </TabsTrigger>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('tabs.closeTab', { title: tab.title })}
                  title={
                    isActive && tabsCtx.isTabLocked(tab.key)
                      ? t('tabs.lockedCloseHint')
                      : t('tabs.closeTab', { title: tab.title })
                  }
                  onClick={() => tabsCtx.closeTab(tab.key)}
                  className="mr-1 size-5 rounded-sm text-muted-foreground/80 hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            );
          })}
        </TabsList>
      </Tabs>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('tabs.actionsLabel')}
              className="h-7 shrink-0 px-2 text-sm text-muted-foreground"
            />
          }
        >
          <span>{t('tabs.actionsButton')}</span>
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
            {t('tabs.closeCurrent')}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canCloseOthers}
            onClick={() => {
              if (canCloseOthers) {
                tabsCtx.closeOtherTabs(activeKey);
              }
            }}
          >
            {t('tabs.closeOthers')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => tabsCtx.closeAllTabs()}>
            {t('tabs.closeAll')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
