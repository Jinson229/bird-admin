import {
  ArrowRight,
  CircleCheck,
  Info,
  Loader2,
  OctagonAlert,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDateTime, formatTimeShort } from '@/common/utils/dateTime';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { SseNotificationItem } from './notificationManager';
import { isSafeInternalSsePath, type SseNotificationLevel } from './types';

export interface SseNotificationCardProps {
  readonly item: SseNotificationItem;
  readonly onDismiss: (id: string) => void;
  readonly onNavigate: (to: string) => void;
}

const LEVEL_STYLE_MAP: Readonly<
  Record<
    SseNotificationLevel,
    {
      readonly containerClass: string;
      readonly iconClass: string;
      readonly progressBarClass: string;
      readonly role: 'status' | 'alert';
    }
  >
> = {
  info: {
    containerClass: 'border-border bg-popover text-popover-foreground',
    iconClass: 'text-sky-600 dark:text-sky-400',
    progressBarClass: 'bg-sky-500/80 dark:bg-sky-400/80',
    role: 'status',
  },
  success: {
    containerClass:
      'border-emerald-500/30 bg-popover text-popover-foreground dark:border-emerald-500/40',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    progressBarClass: 'bg-emerald-500/80 dark:bg-emerald-400/80',
    role: 'status',
  },
  progress: {
    containerClass: 'border-primary/35 bg-popover text-popover-foreground',
    iconClass: 'text-primary',
    progressBarClass: 'bg-primary',
    role: 'status',
  },
  warning: {
    containerClass:
      'border-amber-500/50 border-l-4 border-l-amber-500 bg-popover text-popover-foreground dark:border-amber-400/50 dark:border-l-amber-400',
    iconClass: 'text-amber-600 dark:text-amber-400',
    progressBarClass: 'bg-amber-500',
    role: 'alert',
  },
  alert: {
    containerClass:
      'border-destructive/70 border-l-4 border-l-destructive bg-popover text-popover-foreground ring-1 ring-destructive/25',
    iconClass: 'text-destructive',
    progressBarClass: 'bg-destructive',
    role: 'alert',
  },
};

function renderLevelIcon(level: SseNotificationLevel, className: string) {
  switch (level) {
    case 'info':
      return <Info className={`size-4 shrink-0 ${className}`} aria-hidden="true" />;
    case 'success':
      return <CircleCheck className={`size-4 shrink-0 ${className}`} aria-hidden="true" />;
    case 'progress':
      return <Loader2 className={`size-4 shrink-0 animate-spin ${className}`} aria-hidden="true" />;
    case 'warning':
      return <TriangleAlert className={`size-4 shrink-0 ${className}`} aria-hidden="true" />;
    case 'alert':
      return <OctagonAlert className={`size-4 shrink-0 ${className}`} aria-hidden="true" />;
  }
}

/**
 * 5 级 SSE 通知卡片组件（使用 Tailwind 语义化 CSS Token 兼容明暗主题）：
 * - info / success：底部平滑倒计时进度条（与剩余时长 100% 同步）；
 * - progress：确定性百分比进度条或不确定加载态；
 * - warning / alert：常驻不自动消失，提供显式关闭/确认关闭按钮；
 * - action：二次校验单斜杠站内安全路径后经 SPA 受控导航跳转。
 */
export function SseNotificationCard({ item, onDismiss, onNavigate }: SseNotificationCardProps) {
  const { t } = useTranslation('common');
  const { payload, totalDurationMs, remainingMs } = item;
  const style = LEVEL_STYLE_MAP[payload.level];

  const hasCountdown =
    totalDurationMs !== null && totalDurationMs > 0 && remainingMs !== null;
  const countdownPercent = hasCountdown
    ? Math.max(0, Math.min(100, (remainingMs / totalDurationMs) * 100))
    : 0;

  const isProgressLevel = payload.level === 'progress';
  const progressPercent =
    isProgressLevel && payload.progress !== null
      ? Math.max(0, Math.min(100, payload.progress))
      : null;

  const safeAction =
    payload.action && isSafeInternalSsePath(payload.action.to) ? payload.action : null;

  const shortTime = formatTimeShort(payload.createdAt, '');
  const fullDateTime = formatDateTime(payload.createdAt, '');

  return (
    <div
      role={style.role}
      data-sse-notification-card=""
      data-sse-id={payload.id}
      data-sse-level={payload.level}
      className={`relative shrink-0 overflow-hidden rounded-lg border shadow-md transition-colors ${style.containerClass}`}
    >
      <div className="flex items-start gap-2.5 px-3.5 py-3">
        <div className="mt-0.5">{renderLevelIcon(payload.level, style.iconClass)}</div>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-sm font-semibold leading-snug">{payload.title}</p>
            {payload.category ? (
              <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[10px] font-medium">
                {payload.category}
              </Badge>
            ) : null}
            {shortTime !== '' ? (
              <time
                dateTime={payload.createdAt}
                title={fullDateTime || undefined}
                data-sse-time=""
                className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground/85"
              >
                {shortTime}
              </time>
            ) : null}
          </div>

          <p className="break-words text-xs leading-relaxed text-muted-foreground">
            {payload.content}
          </p>

          {isProgressLevel ? (
            <div className="space-y-1 pt-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{t('sse.progressLabel')}</span>
                <span>
                  {progressPercent !== null
                    ? `${Math.round(progressPercent)}%`
                    : t('sse.processing')}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={t('sse.progressAria')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent !== null ? Math.round(progressPercent) : undefined}
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
              >
                {progressPercent !== null ? (
                  <div
                    className={`h-full rounded-full transition-[width] duration-200 ${style.progressBarClass}`}
                    style={{ width: `${progressPercent}%` }}
                  />
                ) : (
                  <div className={`h-full w-1/3 animate-pulse rounded-full ${style.progressBarClass}`} />
                )}
              </div>
            </div>
          ) : null}

          {safeAction || payload.level === 'alert' ? (
            <div className="flex items-center justify-end gap-2 pt-1.5">
              {safeAction ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onNavigate(safeAction.to)}
                  className="h-6 gap-1 px-2 text-xs"
                >
                  <span>{safeAction.label}</span>
                  <ArrowRight className="size-3" aria-hidden="true" />
                </Button>
              ) : null}

              {payload.level === 'alert' ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="xs"
                  aria-label={t('sse.confirmDismissAlertAria')}
                  onClick={() => onDismiss(payload.id)}
                  className="h-6 px-2.5 text-xs"
                >
                  {t('sse.confirmDismissAlert')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {payload.level === 'warning' || payload.level === 'info' || payload.level === 'success' ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={
              payload.level === 'warning'
                ? t('sse.dismissWarningAria')
                : t('sse.closeNotification')
            }
            onClick={() => onDismiss(payload.id)}
            className="-mr-1 -mt-1 size-6 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {hasCountdown ? (
        <div
          role="progressbar"
          aria-label={t('sse.countdownAria')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(countdownPercent)}
          data-sse-countdown-bar=""
          className="h-1 w-full bg-muted/60"
        >
          <div
            className={`h-full transition-[width] duration-75 ease-linear ${style.progressBarClass}`}
            style={{ width: `${countdownPercent}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
