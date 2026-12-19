import { cn } from 'cn';
import { CalendarIcon, X } from 'lucide-react';
import {
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import type { DateRange } from 'react-day-picker';
import { enUS, zhCN } from 'react-day-picker/locale';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '@/common/hooks/use-mobile';
import { useLocale } from '@/common/i18n/I18nProvider';
import {
  computeDateRangePreset,
  DATE_RANGE_PRESETS,
  extractLocalDatePart,
  extractLocalTimePart,
  formatDateRangeTriggerLabel,
  formatLocalDate,
  normalizeLocalTimeInput,
  parseLocalDateOnly,
  parseStrictLocalDateTime,
  type DateRangePresetKey,
} from '@/common/utils/dateRange';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export interface DateRangeDraftChange {
  readonly start: string;
  readonly end: string;
  readonly startIso?: string;
  readonly endIso?: string;
  readonly startBadInput: boolean;
  readonly endBadInput: boolean;
}

export interface DateRangeFilterProps {
  readonly ref?: Ref<DateRangeFilterHandle>;
  readonly startValue: string;
  readonly endValue: string;
  readonly startIso?: string;
  readonly endIso?: string;
  readonly startBadInput?: boolean;
  readonly endBadInput?: boolean;
  readonly disabled?: boolean;
  /** 可选注入时间工厂（默认 new Date），便于测试固定当前时间与 DST 边界验证快捷范围。 */
  readonly getNow?: () => Date;
  readonly onChange: (next: DateRangeDraftChange) => void;
}

/** 页面查询读取真实输入，整体重置同时清理原生时间控件的未完成片段并收起弹窗。 */
export interface DateRangeFilterHandle {
  readDraft: () => DateRangeDraftChange;
  clear: () => void;
}

const ZH_CALENDAR_FORMATTERS = {
  formatCaption: (date: Date) => `${date.getFullYear()}年${date.getMonth() + 1}月`,
};

const EN_CALENDAR_FORMATTERS = {
  formatCaption: (date: Date) =>
    new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(date),
};

function resolveDisplayMonth(
  startDate: Date | null,
  endDate: Date | null,
  now: Date,
  numberOfMonths: number
): Date {
  if (startDate) {
    return new Date(startDate.getFullYear(), startDate.getMonth(), 1);
  }
  if (endDate) {
    return new Date(endDate.getFullYear(), endDate.getMonth(), 1);
  }
  // 日志场景以回顾历史为主：空值双月视图默认展示「上月 + 本月」，单月视图展示本月。
  const monthOffset = numberOfMonths >= 2 ? -1 : 0;
  return new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
}

function readSideDraft(options: {
  readonly inputEl: HTMLInputElement | null;
  readonly value: string;
  readonly iso: string | undefined;
  readonly badInput: boolean;
  readonly datePart: string | null;
  readonly timePart: string;
  readonly defaultTime: string;
}): { value: string; iso: string | undefined; badInput: boolean } {
  const { inputEl, value, iso, badInput, datePart, timePart, defaultTime } = options;
  if (!inputEl || !datePart) {
    return { value, iso, badInput };
  }

  const nativeTime = inputEl.value;
  const nativeBad = Boolean(inputEl.validity?.badInput);
  if (nativeBad) {
    return { value, iso: undefined, badInput: true };
  }

  if (nativeTime === '') {
    // 弹窗或标签重挂载后原生控件为空，仍须保留先前记录的坏输入直到用户修正或清除。
    if (badInput) {
      return { value, iso: undefined, badInput: true };
    }
    const normalizedDefault = normalizeLocalTimeInput(defaultTime) ?? defaultTime;
    const sameAsCurrent = normalizedDefault === timePart;
    return {
      value: sameAsCurrent ? value : `${datePart}T${normalizedDefault}`,
      iso: sameAsCurrent ? iso : undefined,
      badInput: false,
    };
  }

  const normalizedNative = normalizeLocalTimeInput(nativeTime);
  if (!normalizedNative) {
    return { value, iso: undefined, badInput: true };
  }

  // 原生 time 控件可能省略零秒（01:30 vs 01:30:00）；仅在时刻真正变化时清除快捷 ISO 锚点。
  if (normalizedNative === timePart && !badInput) {
    return { value, iso, badInput: false };
  }

  return {
    value: `${datePart}T${normalizedNative}`,
    iso: undefined,
    badInput: false,
  };
}

/**
 * 日志页共用受控日期时间范围选择器（基于 shadcn/ui Base UI Popover + Calendar 双月范围选择器）：
 * - 触发按钮统一展示具体秒级本地起止时间（或占位文案），右侧独立清空按钮一键清空草稿；
 * - 弹窗左侧整合 8 种自然日历快捷范围，右侧提供双月范围日历（移动端自动折叠为单月）；
 * - 弹窗底部提供开始/结束秒级时间（HH:mm:ss）微调输入，保留单边范围、坏输入阻断与 DST 精确 ISO 锚点；
 * - 快捷选择、日历点击、时间编辑与清空仅更新筛选草稿，绝不自动提交查询。
 */
export function DateRangeFilter({
  ref,
  startValue,
  endValue,
  startIso,
  endIso,
  startBadInput = false,
  endBadInput = false,
  disabled = false,
  getNow = () => new Date(),
  onChange,
}: DateRangeFilterProps) {
  const { locale } = useLocale();
  const { t } = useTranslation('common');
  const isMobile = useIsMobile();
  const numberOfMonths = isMobile ? 1 : 2;
  const calendarLocale = locale === 'en-US' ? enUS : zhCN;
  const calendarFormatters = locale === 'en-US' ? EN_CALENDAR_FORMATTERS : ZH_CALENDAR_FORMATTERS;
  const startTimeInputId = useId();
  const endTimeInputId = useId();

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const startTimeInputRef = useRef<HTMLInputElement | null>(null);
  const endTimeInputRef = useRef<HTMLInputElement | null>(null);

  const startDate = useMemo(() => parseLocalDateOnly(startValue), [startValue]);
  const endDate = useMemo(() => parseLocalDateOnly(endValue), [endValue]);
  const startDatePart = useMemo(() => extractLocalDatePart(startValue), [startValue]);
  const endDatePart = useMemo(() => extractLocalDatePart(endValue), [endValue]);
  const startTimePart = useMemo(() => extractLocalTimePart(startValue) ?? '', [startValue]);
  const endTimePart = useMemo(() => extractLocalTimePart(endValue) ?? '', [endValue]);

  const [open, setOpen] = useState(false);
  const [todayDate, setTodayDate] = useState<Date>(() => getNow());
  const [displayMonth, setDisplayMonth] = useState<Date>(() =>
    resolveDisplayMonth(startDate, endDate, getNow(), numberOfMonths)
  );

  const hasAnyValue =
    startValue.trim() !== '' || endValue.trim() !== '' || startBadInput || endBadInput;
  const hasBadInput = startBadInput || endBadInput;

  const isTimeInverted = useMemo(() => {
    if (startBadInput || endBadInput) {
      return false;
    }
    const parsedStart = parseStrictLocalDateTime(startValue);
    const parsedEnd = parseStrictLocalDateTime(endValue);
    return parsedStart !== null && parsedEnd !== null && parsedStart.getTime() > parsedEnd.getTime();
  }, [startValue, endValue, startBadInput, endBadInput]);

  const triggerLabel = formatDateRangeTriggerLabel({
    start: startValue,
    end: endValue,
    startBadInput,
    endBadInput,
  });

  const selectedCalendarRange = useMemo<DateRange | undefined>(() => {
    if (!startDate) {
      return undefined;
    }
    if (endDate && startDate.getTime() > endDate.getTime()) {
      return { from: startDate, to: undefined };
    }
    return { from: startDate, to: endDate ?? undefined };
  }, [startDate, endDate]);

  const readDraft = useCallback((): DateRangeDraftChange => {
    const startSide = readSideDraft({
      inputEl: startTimeInputRef.current,
      value: startValue,
      iso: startIso,
      badInput: startBadInput,
      datePart: startDatePart,
      timePart: startTimePart,
      defaultTime: '00:00:00',
    });
    const endSide = readSideDraft({
      inputEl: endTimeInputRef.current,
      value: endValue,
      iso: endIso,
      badInput: endBadInput,
      datePart: endDatePart,
      timePart: endTimePart,
      defaultTime: '23:59:59',
    });
    return {
      start: startSide.value,
      end: endSide.value,
      startIso: startSide.iso,
      endIso: endSide.iso,
      startBadInput: startSide.badInput,
      endBadInput: endSide.badInput,
    };
  }, [
    startValue,
    endValue,
    startIso,
    endIso,
    startBadInput,
    endBadInput,
    startDatePart,
    endDatePart,
    startTimePart,
    endTimePart,
  ]);

  const syncNativeTimeDraft = useCallback(() => {
    const next = readDraft();
    if (
      next.start !== startValue ||
      next.end !== endValue ||
      next.startIso !== startIso ||
      next.endIso !== endIso ||
      next.startBadInput !== startBadInput ||
      next.endBadInput !== endBadInput
    ) {
      onChange(next);
    }
  }, [readDraft, startValue, endValue, startIso, endIso, startBadInput, endBadInput, onChange]);

  const latestSyncRef = useRef(syncNativeTimeDraft);
  useLayoutEffect(() => {
    latestSyncRef.current = syncNativeTimeDraft;
  }, [syncNativeTimeDraft]);
  useLayoutEffect(
    () => () => {
      // 原生历史/编程式离页未必触发 blur；在子输入 ref 脱离前补存分段编辑的坏输入。
      latestSyncRef.current();
    },
    []
  );

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        if (disabled) {
          return;
        }
        const now = getNow();
        setTodayDate(now);
        setDisplayMonth(resolveDisplayMonth(startDate, endDate, now, numberOfMonths));
        setOpen(true);
        return;
      }
      syncNativeTimeDraft();
      setOpen(false);
    },
    [disabled, getNow, startDate, endDate, numberOfMonths, syncNativeTimeDraft]
  );

  const clearRange = useCallback(
    (options?: { readonly keepOpen?: boolean; readonly focusTrigger?: boolean }) => {
      if (disabled) {
        return;
      }
      if (startTimeInputRef.current) {
        startTimeInputRef.current.value = '';
      }
      if (endTimeInputRef.current) {
        endTimeInputRef.current.value = '';
      }
      onChange({
        start: '',
        end: '',
        startIso: undefined,
        endIso: undefined,
        startBadInput: false,
        endBadInput: false,
      });
      if (!options?.keepOpen) {
        setOpen(false);
      }
      if (options?.focusTrigger) {
        triggerRef.current?.focus();
      }
    },
    [disabled, onChange]
  );

  const handleClearImperative = useCallback(() => {
    clearRange({ keepOpen: false, focusTrigger: false });
  }, [clearRange]);

  useImperativeHandle(
    ref,
    () => ({ readDraft, clear: handleClearImperative }),
    [readDraft, handleClearImperative]
  );

  const handlePreset = (preset: DateRangePresetKey) => {
    if (disabled) {
      return;
    }
    const now = getNow();
    const computed = computeDateRangePreset(preset, now);
    if (startTimeInputRef.current && (startBadInput || startTimeInputRef.current.validity?.badInput)) {
      startTimeInputRef.current.value = '';
    }
    if (endTimeInputRef.current && (endBadInput || endTimeInputRef.current.validity?.badInput)) {
      endTimeInputRef.current.value = '';
    }
    const computedStartDate = parseLocalDateOnly(computed.start);
    if (computedStartDate) {
      setDisplayMonth(new Date(computedStartDate.getFullYear(), computedStartDate.getMonth(), 1));
    }
    onChange({
      start: computed.start,
      end: computed.end,
      startIso: computed.startIso,
      endIso: computed.endIso,
      startBadInput: false,
      endBadInput: false,
    });
    setOpen(false);
  };

  const handleCalendarSelect = (nextRange: DateRange | undefined) => {
    if (disabled) {
      return;
    }
    if (startTimeInputRef.current && (startBadInput || startTimeInputRef.current.validity?.badInput)) {
      startTimeInputRef.current.value = '';
    }
    if (endTimeInputRef.current && (endBadInput || endTimeInputRef.current.validity?.badInput)) {
      endTimeInputRef.current.value = '';
    }

    if (!nextRange?.from) {
      onChange({
        start: '',
        end: '',
        startIso: undefined,
        endIso: undefined,
        startBadInput: false,
        endBadInput: false,
      });
      return;
    }

    const fromDateStr = formatLocalDate(nextRange.from);
    if (!nextRange.to) {
      // 首次点击起点或重选新区间起点：重置开始时间为 00:00:00，等待第二次点击补全结束日期（亦兼容单边范围）
      onChange({
        start: `${fromDateStr}T00:00:00`,
        end: '',
        startIso: undefined,
        endIso: undefined,
        startBadInput: false,
        endBadInput: false,
      });
      return;
    }

    const toDateStr = formatLocalDate(nextRange.to);
    const keepStartTime = !startBadInput && startTimePart ? startTimePart : '00:00:00';
    const keepEndTime = !endBadInput && endTimePart ? endTimePart : '23:59:59';
    onChange({
      start: `${fromDateStr}T${keepStartTime}`,
      end: `${toDateStr}T${keepEndTime}`,
      startIso: undefined,
      endIso: undefined,
      startBadInput: false,
      endBadInput: false,
    });
  };

  const handleTimeChange = (side: 'start' | 'end', inputEl: HTMLInputElement) => {
    if (disabled) {
      return;
    }
    const isStart = side === 'start';
    const datePart = isStart ? startDatePart : endDatePart;
    if (!datePart) {
      return;
    }

    const nativeBad = Boolean(inputEl.validity?.badInput);
    const rawTime = inputEl.value;
    const defaultTime = isStart ? '00:00:00' : '23:59:59';

    let nextValue: string;
    let nextBad: boolean;
    if (nativeBad) {
      nextValue = isStart ? startValue : endValue;
      nextBad = true;
    } else if (rawTime === '') {
      nextValue = `${datePart}T${defaultTime}`;
      nextBad = false;
    } else {
      const normalized = normalizeLocalTimeInput(rawTime);
      if (!normalized) {
        nextValue = isStart ? startValue : endValue;
        nextBad = true;
      } else {
        nextValue = `${datePart}T${normalized}`;
        nextBad = false;
      }
    }

    if (isStart) {
      onChange({
        start: nextValue,
        end: endValue,
        startIso: undefined,
        endIso,
        startBadInput: nextBad,
        endBadInput,
      });
    } else {
      onChange({
        start: startValue,
        end: nextValue,
        startIso,
        endIso: undefined,
        startBadInput,
        endBadInput: nextBad,
      });
    }
  };

  return (
    <div data-slot="date-range-filter" className="relative inline-flex max-w-full items-center">
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger
          ref={triggerRef}
          render={
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              aria-label={
                hasAnyValue
                  ? t('dateRange.triggerAriaWithValue', { label: triggerLabel })
                  : t('dateRange.triggerAria')
              }
              aria-invalid={hasBadInput || isTimeInverted || undefined}
              data-empty={!hasAnyValue}
              title={hasAnyValue ? triggerLabel : undefined}
              className={cn(
                'h-8 min-w-[220px] max-w-full justify-start px-2.5 text-left font-normal tabular-nums',
                'data-[empty=true]:text-muted-foreground',
                hasAnyValue && !disabled && 'pr-8'
              )}
            />
          }
        >
          <CalendarIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            data-icon="inline-start"
            aria-hidden="true"
          />
          <span className="truncate">{triggerLabel}</span>
        </PopoverTrigger>

        <PopoverContent
          align="start"
          className="w-auto max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
        >
          <div className="flex flex-col sm:flex-row">
            <div
              data-slot="date-range-presets"
              className="flex flex-wrap items-center gap-1 border-b p-2 sm:w-28 sm:shrink-0 sm:flex-col sm:items-stretch sm:gap-0.5 sm:border-r sm:border-b-0"
            >
              <div className="hidden px-2 py-1 text-xs font-medium text-muted-foreground sm:block">
                {t('dateRange.presetsHeading')}
              </div>
              {DATE_RANGE_PRESETS.map((preset) => (
                <Button
                  key={preset.key}
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => handlePreset(preset.key)}
                  className="h-7 justify-start px-2 text-xs font-normal"
                >
                  {t(`dateRange.presets.${preset.key}`)}
                </Button>
              ))}
            </div>

            <div className="p-1">
              <Calendar
                mode="range"
                locale={calendarLocale}
                weekStartsOn={1}
                numberOfMonths={numberOfMonths}
                showOutsideDays={false}
                resetOnSelect
                today={todayDate}
                month={displayMonth}
                onMonthChange={setDisplayMonth}
                selected={selectedCalendarRange}
                onSelect={handleCalendarSelect}
                formatters={calendarFormatters}
              />
            </div>
          </div>

          <div
            data-slot="date-range-time-footer"
            className="flex flex-wrap items-end justify-between gap-3 border-t bg-muted/20 px-3 py-2.5"
          >
            <div className="flex flex-wrap items-end gap-2.5">
              <div className="flex flex-col gap-1">
                <Label
                  htmlFor={startTimeInputId}
                  className="text-xs font-normal text-muted-foreground"
                >
                  {t('dateRange.startTimeLabel')}
                  {startDatePart ? ` (${startDatePart})` : ''}
                </Label>
                <Input
                  id={startTimeInputId}
                  ref={startTimeInputRef}
                  aria-label={t('dateRange.startTimeLabel')}
                  type="time"
                  step={1}
                  disabled={disabled || !startDatePart}
                  value={startDatePart ? (startBadInput ? '' : startTimePart) : ''}
                  aria-invalid={startBadInput || isTimeInverted || undefined}
                  onBlur={syncNativeTimeDraft}
                  onInvalid={syncNativeTimeDraft}
                  onInput={(event) => {
                    const nextBad = Boolean(event.currentTarget.validity?.badInput);
                    if (nextBad !== startBadInput) {
                      handleTimeChange('start', event.currentTarget);
                    }
                  }}
                  onChange={(event) => handleTimeChange('start', event.target)}
                  className="h-8 w-32 appearance-none bg-background text-xs tabular-nums [&::-webkit-calendar-picker-indicator]:hidden [&::-webkit-calendar-picker-indicator]:appearance-none"
                />
              </div>

              <div className="flex flex-col gap-1">
                <Label
                  htmlFor={endTimeInputId}
                  className="text-xs font-normal text-muted-foreground"
                >
                  {t('dateRange.endTimeLabel')}
                  {endDatePart ? ` (${endDatePart})` : ''}
                </Label>
                <Input
                  id={endTimeInputId}
                  ref={endTimeInputRef}
                  aria-label={t('dateRange.endTimeLabel')}
                  type="time"
                  step={1}
                  disabled={disabled || !endDatePart}
                  value={endDatePart ? (endBadInput ? '' : endTimePart) : ''}
                  aria-invalid={endBadInput || isTimeInverted || undefined}
                  onBlur={syncNativeTimeDraft}
                  onInvalid={syncNativeTimeDraft}
                  onInput={(event) => {
                    const nextBad = Boolean(event.currentTarget.validity?.badInput);
                    if (nextBad !== endBadInput) {
                      handleTimeChange('end', event.currentTarget);
                    }
                  }}
                  onChange={(event) => handleTimeChange('end', event.target)}
                  className="h-8 w-32 appearance-none bg-background text-xs tabular-nums [&::-webkit-calendar-picker-indicator]:hidden [&::-webkit-calendar-picker-indicator]:appearance-none"
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {hasAnyValue ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => clearRange({ keepOpen: true })}
                  className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  {t('dateRange.clearButton')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleOpenChange(false)}
                className="h-8 px-3 text-xs"
              >
                {t('dateRange.doneButton')}
              </Button>
            </div>

            {isTimeInverted ? (
              <p className="w-full text-xs text-destructive">{t('dateRange.errors.startAfterEnd')}</p>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>

      {hasAnyValue && !disabled ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('dateRange.clearAria')}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={() => clearRange({ keepOpen: false, focusTrigger: true })}
          className="absolute inset-y-0 right-1.5 z-10 my-auto size-5 rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:not-aria-[haspopup]:translate-y-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
