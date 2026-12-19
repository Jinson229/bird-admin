import { ChevronDown } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { SseNotificationManager } from './notificationManager';
import { SseNotificationCard } from './SseNotificationCard';
import { isAutoDismissLevel } from './types';

export const DEFAULT_SSE_COLLAPSE_THRESHOLD = 3;

const CARD_GAP_PX = 10;
const STACK_PEEK_OFFSET_PX = 8;
const STACK_MAX_VISIBLE_LAYERS = 3;
const VIEWPORT_VERTICAL_MARGIN_PX = 96;
const MIN_AVAILABLE_HEIGHT_PX = 160;
const MIN_SECTION_SCROLL_HEIGHT_PX = 120;
const ESTIMATED_CARD_HEIGHT_PX = 104;
const COLLAPSE_HINT_BAR_HEIGHT_PX = 32;
const COLLAPSE_TRANSITION_MS = 260;
const COLLAPSE_HEIGHT_RELEASE_MS = COLLAPSE_TRANSITION_MS + 20;

export interface SseNotificationViewportProps {
  readonly manager: SseNotificationManager;
  readonly onNavigate: (to: string) => void;
  readonly onHeightChange?: (height: number) => void;
  readonly collapseThreshold?: number;
}

function readWindowHeight(): number {
  if (typeof window === 'undefined' || typeof window.innerHeight !== 'number' || window.innerHeight <= 0) {
    return 900;
  }
  return window.innerHeight;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 右上角受控排序 SSE 通知堆栈容器：
 * - 严格按 alert > warning > progress > success/info 确定性排序，警报恒定首位；
 * - 分区交互策略：
 *   1. 常驻通知区（alert / warning / progress）：参考 Ant Design notification 堆叠逻辑，仅当常驻卡片数 > collapseThreshold（默认 3）
 *      或累计展开高度超出可用窗口高度时自动折叠，保留连续 DOM 与 260ms 平滑过渡（尊重 prefers-reduced-motion）；
 *   2. 自动消失通知区（info / success）：永不折叠，始终自然纵向平铺展开避免错过实时短消息，保留鼠标移入或键盘聚焦暂停倒计时；
 * - 独立合并 hover 与 focus-within 状态，并在收拢过渡期间延迟释放占用高度以保证下方 Sonner Toaster 全程零重叠。
 */
export function SseNotificationViewport({
  manager,
  onNavigate,
  onHeightChange,
  collapseThreshold = DEFAULT_SSE_COLLAPSE_THRESHOLD,
}: SseNotificationViewportProps) {
  const { t } = useTranslation('common');
  const items = useSyncExternalStore(manager.subscribe, manager.getSnapshot, manager.getSnapshot);
  const hasItems = items.length > 0;
  const [interactionState, setInteractionState] = useState<{
    hasItems: boolean;
    hovered: boolean;
    focusedWithin: boolean;
  }>({
    hasItems,
    hovered: false,
    focusedWithin: false,
  });

  // 当列表从非空变为空（如悬停/聚焦态关闭最后一条卡片或登出清空导致容器卸载，未触发 onMouseLeave/onBlur）时，
  // 在渲染期同步复位交互态，确保后续再达到折叠阈值时始终从默认折叠态起步。
  if (interactionState.hasItems !== hasItems) {
    setInteractionState({ hasItems, hovered: false, focusedWithin: false });
  }

  const isInteracting = interactionState.hovered || interactionState.focusedWithin;

  const [windowHeight, setWindowHeight] = useState<number>(() => readWindowHeight());
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({});

  const containerRef = useRef<HTMLDivElement | null>(null);
  const cardNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  // 监听窗口高度变化，确保窗口收窄导致常驻卡片溢出时自动进入折叠态
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleResize = () => {
      setWindowHeight(readWindowHeight());
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // 共享单实例 ResizeObserver 追踪各活跃卡片未受外层缩放与裁剪影响的真实自然高度，
  // 避免折叠态 max-height 裁剪或 scale 变换反过来污染展开坐标与高度溢出判定。
  const updateNodeHeight = useCallback((id: string, node: HTMLDivElement) => {
    const layoutHeight = node.offsetHeight;
    const measured = Math.ceil(layoutHeight > 0 ? layoutHeight : node.getBoundingClientRect().height);
    if (measured <= 0) {
      return;
    }
    setMeasuredHeights((prev) => {
      if (prev[id] === measured) {
        return prev;
      }
      const next: Record<string, number> = {};
      for (const activeId of cardNodesRef.current.keys()) {
        const existingHeight = prev[activeId];
        if (existingHeight !== undefined) {
          next[activeId] = existingHeight;
        }
      }
      next[id] = measured;
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target;
        if (!(target instanceof HTMLDivElement)) {
          continue;
        }
        const id = target.dataset.sseCardMeasureId;
        if (id) {
          updateNodeHeight(id, target);
        }
      }
    });
    resizeObserverRef.current = observer;

    for (const [id, node] of cardNodesRef.current.entries()) {
      observer.observe(node);
      updateNodeHeight(id, node);
    }

    return () => {
      observer.disconnect();
      if (resizeObserverRef.current === observer) {
        resizeObserverRef.current = null;
      }
    };
  }, [updateNodeHeight]);

  // 稳定单一 ref 回调配合 React 19 清理函数：避免 50ms 倒计时重渲染反复触发 ResizeObserver 解绑/重绑与同步回流
  const handleCardMeasureRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) {
        return;
      }
      const id = node.dataset.sseCardMeasureId;
      if (!id) {
        return;
      }
      cardNodesRef.current.set(id, node);
      resizeObserverRef.current?.observe(node);
      updateNodeHeight(id, node);

      return () => {
        if (cardNodesRef.current.get(id) === node) {
          resizeObserverRef.current?.unobserve(node);
          cardNodesRef.current.delete(id);
        }
      };
    },
    [updateNodeHeight]
  );

  // 悬停或内部聚焦任一成立即保持全部自动消失倒计时暂停；两者均结束或列表清空时恢复计时
  useEffect(() => {
    manager.setPaused(hasItems && isInteracting);
  }, [hasItems, isInteracting, manager]);

  const { persistentItems, autoDismissItems } = useMemo(() => {
    const persistent = [];
    const autoDismiss = [];
    for (const item of items) {
      if (isAutoDismissLevel(item.payload.level)) {
        autoDismiss.push(item);
      } else {
        persistent.push(item);
      }
    }
    return { persistentItems: persistent, autoDismissItems: autoDismiss };
  }, [items]);

  const layout = useMemo(() => {
    const persistentHeights = persistentItems.map(
      (item) => measuredHeights[item.id] ?? ESTIMATED_CARD_HEIGHT_PX
    );
    const expandedOffsets: number[] = [];
    let persistentCursor = 0;
    for (let i = 0; i < persistentHeights.length; i += 1) {
      expandedOffsets.push(persistentCursor);
      persistentCursor +=
        (persistentHeights[i] ?? ESTIMATED_CARD_HEIGHT_PX) +
        (i < persistentHeights.length - 1 ? CARD_GAP_PX : 0);
    }

    const totalPersistentExpandedHeight = persistentCursor;

    let autoDismissTotalHeight = 0;
    for (let i = 0; i < autoDismissItems.length; i += 1) {
      const item = autoDismissItems[i];
      const h = (item ? measuredHeights[item.id] : undefined) ?? ESTIMATED_CARD_HEIGHT_PX;
      autoDismissTotalHeight += h + (i < autoDismissItems.length - 1 ? CARD_GAP_PX : 0);
    }

    const availableHeight = Math.max(MIN_AVAILABLE_HEIGHT_PX, windowHeight - VIEWPORT_VERTICAL_MARGIN_PX);
    // 仅常驻类（alert/warning/progress）参与自动折叠；折叠阈值保持锚定完整视口高度，避免短期 info 进出引起折叠抖动
    const shouldAutoCollapse =
      persistentItems.length > collapseThreshold ||
      (persistentItems.length > 1 && totalPersistentExpandedHeight > availableHeight);

    const frontHeight = persistentHeights[0] ?? ESTIMATED_CARD_HEIGHT_PX;
    const visibleStackLayers = Math.min(persistentItems.length, STACK_MAX_VISIBLE_LAYERS);
    const collapsedStackHeight =
      persistentItems.length > 0
        ? frontHeight + Math.max(0, visibleStackLayers - 1) * STACK_PEEK_OFFSET_PX
        : 0;

    // 整体视口预算分配：保证常驻区与自动消失区总高度绝不超过 availableHeight，
    // 在小窗口下优先保全常驻区（尤其警报首位）与至少一张自动消失卡的可达性，超出时各自提供独立纵向滚动。
    const hasPersistent = persistentItems.length > 0;
    const hasAutoDismiss = autoDismissItems.length > 0;
    const sectionGap = hasPersistent && hasAutoDismiss ? CARD_GAP_PX : 0;

    let persistentScrollMaxHeight = availableHeight;

    if (hasPersistent && hasAutoDismiss) {
      const usableHeight = Math.max(MIN_SECTION_SCROLL_HEIGHT_PX, availableHeight - sectionGap);
      // 展开滚动时优先保证常驻区与自动消失区总高度不超过 availableHeight，
      // 尽量保全自动消失区自然高度，同时在极端小屏下保留至少半屏/首卡高度给常驻区。
      const minPersistentShare = Math.min(
        totalPersistentExpandedHeight,
        Math.max(frontHeight, Math.floor(usableHeight * 0.5))
      );
      const reservedForAutoDismiss = Math.min(
        autoDismissTotalHeight,
        Math.max(MIN_SECTION_SCROLL_HEIGHT_PX, usableHeight - minPersistentShare)
      );
      persistentScrollMaxHeight = Math.max(
        MIN_SECTION_SCROLL_HEIGHT_PX,
        usableHeight - reservedForAutoDismiss
      );
    }

    return {
      persistentHeights,
      expandedOffsets,
      totalPersistentExpandedHeight,
      autoDismissTotalHeight,
      availableHeight,
      persistentScrollMaxHeight,
      shouldAutoCollapse,
      frontHeight,
      collapsedStackHeight,
    };
  }, [persistentItems, autoDismissItems, measuredHeights, windowHeight, collapseThreshold]);

  const isCollapsed = layout.shouldAutoCollapse && !isInteracting;
  const isExpanded = !isCollapsed;

  // 计算当前两区各自的实时最大高度，确保无论折叠或展开态，整体通知区均严格封顶于 availableHeight
  const effectiveAutoDismissMaxHeight = useMemo(() => {
    if (autoDismissItems.length === 0) {
      return layout.availableHeight;
    }
    if (persistentItems.length === 0) {
      return layout.availableHeight;
    }
    const usableHeight = Math.max(MIN_SECTION_SCROLL_HEIGHT_PX, layout.availableHeight - CARD_GAP_PX);
    const currentPersistentHeight = isCollapsed
      ? layout.collapsedStackHeight + COLLAPSE_HINT_BAR_HEIGHT_PX
      : Math.min(layout.totalPersistentExpandedHeight, layout.persistentScrollMaxHeight);
    return Math.max(MIN_SECTION_SCROLL_HEIGHT_PX, usableHeight - currentPersistentHeight);
  }, [
    autoDismissItems.length,
    persistentItems.length,
    isCollapsed,
    layout.availableHeight,
    layout.collapsedStackHeight,
    layout.totalPersistentExpandedHeight,
    layout.persistentScrollMaxHeight,
  ]);

  // 计算整体目标可视外框高度（常驻区 + 自动消失区，严格封顶于 availableHeight）；
  // 收拢动画期间延迟下调上报高度直至 260ms 过渡完成，避免 Sonner Toaster 提前上移重叠。
  const targetViewportHeight = useMemo(() => {
    if (items.length === 0) {
      return 0;
    }
    const persistentVisualHeight =
      persistentItems.length === 0
        ? 0
        : isCollapsed
          ? layout.collapsedStackHeight + COLLAPSE_HINT_BAR_HEIGHT_PX
          : Math.min(layout.totalPersistentExpandedHeight, layout.persistentScrollMaxHeight);
    const autoDismissVisualHeight =
      autoDismissItems.length === 0
        ? 0
        : Math.min(layout.autoDismissTotalHeight, effectiveAutoDismissMaxHeight);
    const sectionGap = persistentItems.length > 0 && autoDismissItems.length > 0 ? CARD_GAP_PX : 0;
    return Math.min(
      layout.availableHeight,
      persistentVisualHeight + sectionGap + autoDismissVisualHeight
    );
  }, [
    items.length,
    persistentItems.length,
    autoDismissItems.length,
    isCollapsed,
    layout.availableHeight,
    layout.collapsedStackHeight,
    layout.totalPersistentExpandedHeight,
    layout.persistentScrollMaxHeight,
    layout.autoDismissTotalHeight,
    effectiveAutoDismissMaxHeight,
  ]);

  const lastReportedHeightRef = useRef<number>(0);
  const collapseHeightReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCollapseHeightReleaseTimer = useCallback(() => {
    if (collapseHeightReleaseTimerRef.current !== null) {
      clearTimeout(collapseHeightReleaseTimerRef.current);
      collapseHeightReleaseTimerRef.current = null;
    }
  }, []);

  const reportHeightNow = useCallback(
    (height: number) => {
      clearCollapseHeightReleaseTimer();
      lastReportedHeightRef.current = height;
      onHeightChange?.(height);
    },
    [clearCollapseHeightReleaseTimer, onHeightChange]
  );

  useEffect(() => {
    const previousHeight = lastReportedHeightRef.current;

    if (
      targetViewportHeight === 0 ||
      targetViewportHeight >= previousHeight ||
      prefersReducedMotion()
    ) {
      reportHeightNow(targetViewportHeight);
      return;
    }

    clearCollapseHeightReleaseTimer();
    collapseHeightReleaseTimerRef.current = setTimeout(() => {
      collapseHeightReleaseTimerRef.current = null;
      lastReportedHeightRef.current = targetViewportHeight;
      onHeightChange?.(targetViewportHeight);
    }, COLLAPSE_HEIGHT_RELEASE_MS);

    return clearCollapseHeightReleaseTimer;
  }, [targetViewportHeight, reportHeightNow, clearCollapseHeightReleaseTimer, onHeightChange]);

  if (items.length === 0) {
    return null;
  }

  const handleMouseEnter = () => {
    setInteractionState((prev) => (prev.hovered ? prev : { ...prev, hasItems: true, hovered: true }));
  };

  const handleMouseLeave = () => {
    setInteractionState((prev) => (prev.hovered ? { ...prev, hovered: false } : prev));
  };

  const handleFocus = () => {
    setInteractionState((prev) =>
      prev.focusedWithin ? prev : { ...prev, hasItems: true, focusedWithin: true }
    );
  };

  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && containerRef.current?.contains(nextTarget)) {
      return;
    }
    setInteractionState((prev) => (prev.focusedWithin ? { ...prev, focusedWithin: false } : prev));
  };

  const stageHeight = isCollapsed ? layout.collapsedStackHeight : layout.totalPersistentExpandedHeight;
  const shouldScrollExpanded =
    isExpanded && layout.totalPersistentExpandedHeight > layout.persistentScrollMaxHeight;
  const shouldScrollAutoDismiss = layout.autoDismissTotalHeight > effectiveAutoDismissMaxHeight;
  const currentPersistentVisualHeight =
    persistentItems.length === 0
      ? 0
      : isCollapsed
        ? layout.collapsedStackHeight + COLLAPSE_HINT_BAR_HEIGHT_PX
        : Math.min(layout.totalPersistentExpandedHeight, layout.persistentScrollMaxHeight);
  const currentAutoDismissVisualHeight =
    autoDismissItems.length === 0
      ? 0
      : Math.min(layout.autoDismissTotalHeight, effectiveAutoDismissMaxHeight);
  const shouldScrollOuterViewport =
    currentPersistentVisualHeight +
      (persistentItems.length > 0 && autoDismissItems.length > 0 ? CARD_GAP_PX : 0) +
      currentAutoDismissVisualHeight >
    layout.availableHeight;

  return (
    <section
      ref={containerRef}
      aria-label={t('sse.viewportAria')}
      data-sse-viewport=""
      data-sse-auto-collapse={layout.shouldAutoCollapse ? 'true' : 'false'}
      data-sse-collapsed={isCollapsed ? 'true' : 'false'}
      data-sse-expanded={isExpanded ? 'true' : 'false'}
      data-sse-count={String(items.length)}
      data-sse-persistent-count={String(persistentItems.length)}
      data-sse-auto-dismiss-count={String(autoDismissItems.length)}
      style={{
        maxHeight: `${layout.availableHeight}px`,
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={`fixed top-4 right-4 z-[100] flex w-[356px] max-w-[calc(100vw-2rem)] flex-col gap-2.5 sm:top-6 sm:right-6 ${
        shouldScrollOuterViewport ? 'overflow-y-auto' : 'overflow-visible'
      }`}
    >
      {/* 常驻通知区（alert / warning / progress）：按个数阈值或窗口高度自动折叠，始终居顶不收缩 */}
      {persistentItems.length > 0 ? (
        <div data-sse-persistent-section="" className="shrink-0">
          <div
            data-sse-scroll-shell=""
            style={{
              maxHeight: `${layout.persistentScrollMaxHeight}px`,
            }}
            className={`transition-[max-height] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
              shouldScrollExpanded ? 'overflow-y-auto pr-0.5' : 'overflow-visible'
            }`}
          >
            <div
              data-sse-list=""
              style={{ height: `${stageHeight}px` }}
              onTransitionEnd={(event) => {
                if (event.target === event.currentTarget && event.propertyName === 'height') {
                  if (collapseHeightReleaseTimerRef.current !== null) {
                    reportHeightNow(targetViewportHeight);
                  }
                }
              }}
              className="relative w-full transition-[height] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            >
              {persistentItems.map((item, idx) => {
                const cardHeight = layout.persistentHeights[idx] ?? ESTIMATED_CARD_HEIGHT_PX;
                const zIndex = persistentItems.length - idx;

                let translateY = layout.expandedOffsets[idx] ?? 0;
                let scale = 1;
                let opacity = 1;
                let isCardVisible = true;
                let isInteractive = true;
                let collapsedMaxHeight: number | undefined;

                if (isCollapsed) {
                  if (idx === 0) {
                    translateY = 0;
                    scale = 1;
                    opacity = 1;
                    isCardVisible = true;
                    isInteractive = true;
                  } else if (idx < STACK_MAX_VISIBLE_LAYERS) {
                    const effectiveHeight = Math.min(cardHeight, layout.frontHeight);
                    scale = 1 - idx * 0.04;
                    translateY =
                      Math.max(0, layout.frontHeight - effectiveHeight * scale) +
                      idx * STACK_PEEK_OFFSET_PX;
                    opacity = idx === 1 ? 0.92 : 0.8;
                    isCardVisible = false;
                    isInteractive = false;
                    collapsedMaxHeight = layout.frontHeight;
                  } else {
                    const effectiveHeight = Math.min(cardHeight, layout.frontHeight);
                    scale = 0.88;
                    translateY =
                      Math.max(0, layout.frontHeight - effectiveHeight * scale) +
                      (STACK_MAX_VISIBLE_LAYERS - 1) * STACK_PEEK_OFFSET_PX;
                    opacity = 0;
                    isCardVisible = false;
                    isInteractive = false;
                    collapsedMaxHeight = layout.frontHeight;
                  }
                }

                return (
                  <div
                    key={item.id}
                    data-sse-card-wrapper=""
                    data-sse-card-wrapper-id={item.id}
                    data-sse-card-visible={isCardVisible ? 'true' : 'false'}
                    aria-hidden={!isCardVisible}
                    style={{
                      transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
                      opacity,
                      zIndex,
                      maxHeight: collapsedMaxHeight !== undefined ? `${collapsedMaxHeight}px` : undefined,
                    }}
                    className={`absolute top-0 right-0 left-0 origin-top rounded-lg will-change-transform transition-[transform,opacity,max-height] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                      isInteractive ? 'pointer-events-auto' : 'pointer-events-none overflow-hidden'
                    }`}
                  >
                    <div ref={handleCardMeasureRef} data-sse-card-measure-id={item.id}>
                      <SseNotificationCard
                        item={item}
                        onDismiss={(id) => manager.dismiss(id)}
                        onNavigate={onNavigate}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {layout.shouldAutoCollapse ? (
            <div
              data-sse-collapse-hint=""
              aria-hidden={!isCollapsed}
              className={`overflow-hidden transition-[max-height,opacity,margin] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                isCollapsed ? 'mt-1.5 max-h-9 opacity-100' : 'mt-0 max-h-0 opacity-0 pointer-events-none'
              }`}
            >
              <button
                type="button"
                tabIndex={isCollapsed ? 0 : -1}
                onClick={handleFocus}
                className="flex w-full items-center justify-center gap-1 rounded-md border border-border/70 bg-popover/95 px-2.5 py-1 text-[11px] font-medium text-muted-foreground shadow-xs transition-colors hover:text-foreground"
              >
                <span>
                  {t('sse.persistentCollapsedHint', { count: persistentItems.length })}
                </span>
                <ChevronDown className="size-3" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 自动消失通知区（info / success）：永不折叠，小视口下受最大高度约束并提供独立纵向滚动 */}
      {autoDismissItems.length > 0 ? (
        <div
          data-sse-auto-dismiss-list=""
          style={{
            maxHeight: `${effectiveAutoDismissMaxHeight}px`,
          }}
          className={`flex min-h-0 flex-col gap-2.5 ${
            shouldScrollAutoDismiss ? 'overflow-y-auto pr-0.5' : 'overflow-visible'
          }`}
        >
          {autoDismissItems.map((item) => (
            <div
              key={item.id}
              data-sse-card-wrapper=""
              data-sse-card-wrapper-id={item.id}
              data-sse-card-visible="true"
              aria-hidden="false"
              className="shrink-0"
            >
              <div ref={handleCardMeasureRef} data-sse-card-measure-id={item.id}>
                <SseNotificationCard
                  item={item}
                  onDismiss={(id) => manager.dismiss(id)}
                  onNavigate={onNavigate}
                />
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
