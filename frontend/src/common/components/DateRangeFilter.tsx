import { CalendarClock, X } from 'lucide-react';
import { useCallback, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import {
  computeDateRangePreset,
  DATE_RANGE_PRESETS,
  type DateRangePresetKey,
} from '@/common/utils/dateRange';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';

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

/** 页面查询读取真实输入，整体重置同时清理原生日期控件的未完成片段。 */
export interface DateRangeFilterHandle {
  readDraft: () => DateRangeDraftChange;
  clear: () => void;
}

function normalizeNativeDateTime(value: string): string {
  // datetime-local 会省略零秒/零毫秒；比较本地显示值时不能把格式归一化误判为用户改时刻。
  return value.replace(/(T\d{2}:\d{2}):00(?:\.0{1,3})?$/, '$1').replace(/\.0{1,3}$/, '');
}

/**
 * 日志页共用受控时间范围筛选组件：
 * - 保留两个秒级 datetime-local 输入（step=1）与单边范围语义，实时上报 validity.badInput 坏输入；
 * - 快捷菜单点击时同步产出精确带偏移 ISO 锚点（startIso/endIso），仅用户手改某端输入时清空该端锚点；
 * - 快捷选择、手动编辑与清空仅更新筛选草稿，绝不自动提交查询。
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
  const startInputRef = useRef<HTMLInputElement | null>(null);
  const endInputRef = useRef<HTMLInputElement | null>(null);
  const hasAnyValue =
    startValue.trim() !== '' || endValue.trim() !== '' || startBadInput || endBadInput;

  const readDraft = useCallback((): DateRangeDraftChange => {
    const nativeStart = startInputRef.current?.value ?? startValue;
    const nativeEnd = endInputRef.current?.value ?? endValue;
    const nativeStartBad = Boolean(startInputRef.current?.validity.badInput);
    const nativeEndBad = Boolean(endInputRef.current?.validity.badInput);
    const sameStart = normalizeNativeDateTime(nativeStart) === normalizeNativeDateTime(startValue);
    const sameEnd = normalizeNativeDateTime(nativeEnd) === normalizeNativeDateTime(endValue);
    return {
      start: sameStart && !nativeStartBad ? startValue : nativeStart,
      end: sameEnd && !nativeEndBad ? endValue : nativeEnd,
      startIso: sameStart && !nativeStartBad ? startIso : undefined,
      endIso: sameEnd && !nativeEndBad ? endIso : undefined,
      // 标签重挂载后原生控件为空，仍须保留先前记录的坏输入，直到编辑或明确清除。
      startBadInput: nativeStartBad || (sameStart && startBadInput),
      endBadInput: nativeEndBad || (sameEnd && endBadInput),
    };
  }, [startValue, endValue, startIso, endIso, startBadInput, endBadInput]);

  const syncNativeDraft = useCallback(() => {
    const next = readDraft();
    if (
      next.start !== startValue || next.end !== endValue ||
      next.startBadInput !== startBadInput || next.endBadInput !== endBadInput
    ) {
      onChange(next);
    }
  }, [readDraft, startValue, endValue, startBadInput, endBadInput, onChange]);

  const latestSyncRef = useRef(syncNativeDraft);
  useLayoutEffect(() => {
    latestSyncRef.current = syncNativeDraft;
  }, [syncNativeDraft]);
  useLayoutEffect(() => () => {
    // 原生历史/编程式离页未必触发 blur；在子输入 ref 脱离前补存分段编辑的坏输入。
    latestSyncRef.current();
  }, []);

  const handlePreset = (preset: DateRangePresetKey) => {
    if (disabled) {
      return;
    }
    const computed = computeDateRangePreset(preset, getNow());
    onChange({
      start: computed.start,
      end: computed.end,
      startIso: computed.startIso,
      endIso: computed.endIso,
      startBadInput: false,
      endBadInput: false,
    });
  };

  const handleClear = useCallback(() => {
    if (disabled) {
      return;
    }
    // value 已是空串时，React 不会再次赋值；显式写入可清除浏览器内部的未完成片段。
    if (startInputRef.current) {
      startInputRef.current.value = '';
    }
    if (endInputRef.current) {
      endInputRef.current.value = '';
    }
    onChange({
      start: '',
      end: '',
      startIso: undefined,
      endIso: undefined,
      startBadInput: false,
      endBadInput: false,
    });
  }, [disabled, onChange]);

  useImperativeHandle(ref, () => ({ readDraft, clear: handleClear }), [readDraft, handleClear]);

  return (
    <div data-slot="date-range-filter" className="inline-flex flex-wrap items-center gap-1.5">
      <Input
        ref={startInputRef}
        aria-label="开始时间"
        type="datetime-local"
        step={1}
        disabled={disabled}
        value={startValue}
        aria-invalid={startBadInput || undefined}
        onBlur={syncNativeDraft}
        onInvalid={syncNativeDraft}
        onInput={(event) => {
          const nextBad = Boolean(event.currentTarget.validity?.badInput);
          if (nextBad !== startBadInput) {
            onChange({
              start: event.currentTarget.value,
              end: endValue,
              startIso: undefined,
              endIso,
              startBadInput: nextBad,
              endBadInput,
            });
          }
        }}
        onChange={(event) => {
          onChange({
            start: event.target.value,
            end: endValue,
            startIso: undefined,
            endIso,
            startBadInput: Boolean(event.target.validity?.badInput),
            endBadInput,
          });
        }}
        className="w-48"
      />

      <Input
        ref={endInputRef}
        aria-label="结束时间"
        type="datetime-local"
        step={1}
        disabled={disabled}
        value={endValue}
        aria-invalid={endBadInput || undefined}
        onBlur={syncNativeDraft}
        onInvalid={syncNativeDraft}
        onInput={(event) => {
          const nextBad = Boolean(event.currentTarget.validity?.badInput);
          if (nextBad !== endBadInput) {
            onChange({
              start: startValue,
              end: event.currentTarget.value,
              startIso,
              endIso: undefined,
              startBadInput,
              endBadInput: nextBad,
            });
          }
        }}
        onChange={(event) => {
          onChange({
            start: startValue,
            end: event.target.value,
            startIso,
            endIso: undefined,
            startBadInput,
            endBadInput: Boolean(event.target.validity?.badInput),
          });
        }}
        className="w-48"
      />

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              aria-label="快捷范围"
              className="h-8 gap-1 px-2.5 text-xs"
            />
          }
        >
          <CalendarClock className="size-3.5" aria-hidden="true" />
          <span>快捷范围</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {DATE_RANGE_PRESETS.map((preset) => (
            <DropdownMenuItem key={preset.key} onClick={() => handlePreset(preset.key)}>
              {preset.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {hasAnyValue && !disabled ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="清空时间范围"
          onClick={handleClear}
          className="size-8 text-muted-foreground hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
