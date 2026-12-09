import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { DateRangeFilter, type DateRangeFilterHandle } from '@/common/components/DateRangeFilter';
import {
  computeDateRangePreset,
  formatIsoWithLocalOffset,
  parseStrictLocalDateTime,
  validateAndSerializeDateRange,
} from '@/common/utils/dateRange';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

describe('ClearableSelect & DateRange utilities/component (Tasks 4.1, 5.1, 5.2)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('ClearableSelect renders external clear button only when clearable && hasValue && !disabled, does not submit form, and keeps focus stable', () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());

    function Harness({
      initialValue,
      clearable = true,
      disabled = false,
    }: {
      initialValue: string;
      clearable?: boolean;
      disabled?: boolean;
    }) {
      const [val, setVal] = useState(initialValue);
      return (
        <form onSubmit={onSubmit}>
          <ClearableSelect
            hasValue={val !== 'all'}
            clearable={clearable}
            disabled={disabled}
            clearLabel="清除测试筛选"
            onClear={() => setVal('all')}
          >
            <Select value={val} onValueChange={(next) => setVal(next ?? 'all')}>
              <SelectTrigger aria-label="测试下拉">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部</SelectItem>
                <SelectItem value="1">启用</SelectItem>
              </SelectContent>
            </Select>
          </ClearableSelect>
          <span data-testid="val">{val}</span>
        </form>
      );
    }

    // 空值（all）时不显示清除按钮
    render(<Harness initialValue="all" />);
    expect(screen.queryByRole('button', { name: '清除测试筛选' })).not.toBeInTheDocument();

    // 禁用态或不可清除态不显示清除按钮
    cleanup();
    render(<Harness initialValue="1" disabled />);
    expect(screen.queryByRole('button', { name: '清除测试筛选' })).not.toBeInTheDocument();

    cleanup();
    render(<Harness initialValue="1" clearable={false} />);
    expect(screen.queryByRole('button', { name: '清除测试筛选' })).not.toBeInTheDocument();

    // 有值且可清除：点击清除按钮置回 all，不提交表单且焦点回到触发器
    cleanup();
    render(<Harness initialValue="1" />);
    const clearBtn = screen.getByRole('button', { name: '清除测试筛选' });
    expect(clearBtn).toHaveAttribute('type', 'button');
    fireEvent.click(clearBtn);
    expect(screen.getByTestId('val')).toHaveTextContent('all');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText('测试下拉'));
    expect(screen.queryByRole('button', { name: '清除测试筛选' })).not.toBeInTheDocument();
  });

  it('computeDateRangePreset computes all 8 natural calendar presets including Monday boundary, last second, leap year, and cross-year', () => {
    // 2026-12-08 14:30:45（周二）
    const tuesday = new Date(2026, 11, 8, 14, 30, 45, 789);
    expect(computeDateRangePreset('today', tuesday)).toMatchObject({
      start: '2026-12-08T00:00:00',
      end: '2026-12-08T14:30:45',
    });
    expect(computeDateRangePreset('yesterday', tuesday)).toMatchObject({
      start: '2026-12-07T00:00:00',
      end: '2026-12-07T23:59:59',
    });
    expect(computeDateRangePreset('this_week', tuesday)).toMatchObject({
      start: '2026-12-07T00:00:00',
      end: '2026-12-08T14:30:45',
    });
    expect(computeDateRangePreset('last_week', tuesday)).toMatchObject({
      start: '2026-11-30T00:00:00',
      end: '2026-12-06T23:59:59',
    });
    expect(computeDateRangePreset('this_month', tuesday)).toMatchObject({
      start: '2026-12-01T00:00:00',
      end: '2026-12-08T14:30:45',
    });
    expect(computeDateRangePreset('last_month', tuesday)).toMatchObject({
      start: '2026-11-01T00:00:00',
      end: '2026-11-30T23:59:59',
    });
    expect(computeDateRangePreset('last_7_days', tuesday)).toMatchObject({
      start: '2026-12-02T00:00:00',
      end: '2026-12-08T14:30:45',
    });
    expect(computeDateRangePreset('last_30_days', tuesday)).toMatchObject({
      start: '2026-11-09T00:00:00',
      end: '2026-12-08T14:30:45',
    });

    // 周日场景（2026-12-13 是周日）：周一为周起点，本周起点应为 2026-12-07
    const sunday = new Date(2026, 11, 13, 9, 5, 0, 0);
    expect(computeDateRangePreset('this_week', sunday)).toMatchObject({
      start: '2026-12-07T00:00:00',
      end: '2026-12-13T09:05:00',
    });

    // 闰年 2024-03-01 上月应精确到 2024-02-29T23:59:59；跨年 2026-01-01 昨天与上月精确到 2025-12-31
    expect(computeDateRangePreset('last_month', new Date(2024, 2, 1, 10, 0, 0))).toMatchObject({
      start: '2024-02-01T00:00:00',
      end: '2024-02-29T23:59:59',
    });
    expect(computeDateRangePreset('yesterday', new Date(2026, 0, 1, 0, 15, 0))).toMatchObject({
      start: '2025-12-31T00:00:00',
      end: '2025-12-31T23:59:59',
    });
    expect(computeDateRangePreset('last_month', new Date(2026, 0, 1, 0, 15, 0))).toMatchObject({
      start: '2025-12-01T00:00:00',
      end: '2025-12-31T23:59:59',
    });
  });

  it('strictly validates local dates, rejects impossible dates/inverted ranges/badInput, and serializes whole-second ISO 8601 with explicit offset', () => {
    // 拒绝 2026-02-30、2025-02-29 等不存在日期
    expect(parseStrictLocalDateTime('2026-02-30T10:00:00')).toBeNull();
    expect(parseStrictLocalDateTime('2025-02-29T10:00:00')).toBeNull();
    expect(parseStrictLocalDateTime('2024-02-29T23:59:59')).not.toBeNull();

    // 整秒 ISO 8601 带明确偏移且不含毫秒小数
    const iso = formatIsoWithLocalOffset(new Date(2026, 11, 8, 14, 30, 45, 999));
    expect(iso).toMatch(/^2026-12-08T14:30:45[+-]\d{2}:\d{2}$/);
    expect(iso).not.toContain('.999');

    // 单边范围允许且空端为 undefined
    const leftOnly = validateAndSerializeDateRange({
      startInput: '2026-12-08T08:00:00',
      endInput: '',
    });
    expect(leftOnly.ok).toBe(true);
    if (leftOnly.ok) {
      expect(leftOnly.startTime).toMatch(/^2026-12-08T08:00:00[+-]\d{2}:\d{2}$/);
      expect(leftOnly.endTime).toBeUndefined();
    }

    // 倒挂范围与 badInput 均返回 ok=false
    expect(
      validateAndSerializeDateRange({
        startInput: '2026-12-08T12:00:00',
        endInput: '2026-12-08T09:00:00',
      }).ok
    ).toBe(false);
    expect(
      validateAndSerializeDateRange({
        startInput: '',
        endInput: '',
        startBadInput: true,
      }).ok
    ).toBe(false);
  });

  it('keeps preset ISO anchors when native datetime-local omits zero seconds', () => {
    const onChange = vi.fn();
    const initial = {
      start: '2026-11-01T00:00:00',
      end: '2026-11-01T01:30:00',
      startIso: '2026-11-01T00:00:00-04:00',
      endIso: '2026-11-01T01:30:00-05:00',
      startBadInput: false,
      endBadInput: false,
    };
    const observed: { draft?: ReturnType<DateRangeFilterHandle['readDraft']> } = {};
    function Harness() {
      const ref = useRef<DateRangeFilterHandle | null>(null);
      return <>
        <DateRangeFilter ref={ref} startValue={initial.start} endValue={initial.end}
          startIso={initial.startIso} endIso={initial.endIso} onChange={onChange} />
        <button onClick={() => { observed.draft = ref.current?.readDraft(); }}>读取真实范围</button>
      </>;
    }
    render(<Harness />);
    const end = screen.getByLabelText('结束时间') as HTMLInputElement;
    end.value = '2026-11-01T01:30';
    fireEvent.blur(end);
    fireEvent.click(screen.getByRole('button', { name: '读取真实范围' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(observed.draft).toEqual(initial);
  });

  it('DateRangeFilter sets both ends on preset click and clears without submitting parent form', async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const fixedNow = new Date(2026, 11, 8, 14, 30, 45, 0);

    function Harness() {
      const [range, setRange] = useState({
        start: '',
        end: '',
        startBadInput: false,
        endBadInput: false,
      });
      return (
        <form onSubmit={onSubmit}>
          <DateRangeFilter
            startValue={range.start}
            endValue={range.end}
            startBadInput={range.startBadInput}
            endBadInput={range.endBadInput}
            getNow={() => fixedNow}
            onChange={setRange}
          />
          <span data-testid="range-start">{range.start}</span>
          <span data-testid="range-end">{range.end}</span>
        </form>
      );
    }

    render(<Harness />);
    expect(screen.queryByRole('button', { name: '清空时间范围' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '快捷范围' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '最近 7 天' }));

    expect(screen.getByTestId('range-start')).toHaveTextContent('2026-12-02T00:00:00');
    expect(screen.getByTestId('range-end')).toHaveTextContent('2026-12-08T14:30:45');
    expect((screen.getByLabelText('结束时间') as HTMLInputElement).value).toMatch(
      /^2026-12-08T14:30:45(?:\.000)?$/
    );
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '清空时间范围' }));
    expect(screen.getByTestId('range-start')).toHaveTextContent('');
    expect(screen.getByTestId('range-end')).toHaveTextContent('');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
