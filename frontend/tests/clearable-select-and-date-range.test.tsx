import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearableSelect } from '@/common/components/ClearableSelect';
import { DateRangeFilter, type DateRangeFilterHandle } from '@/common/components/DateRangeFilter';
import {
  combineLocalDateAndTime,
  computeDateRangePreset,
  extractLocalDatePart,
  extractLocalTimePart,
  formatDateRangeTriggerLabel,
  formatIsoWithLocalOffset,
  normalizeLocalTimeInput,
  parseLocalDateOnly,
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

  it('ClearableSelect renders in-field sibling clear button only when clearable && hasValue && !disabled, does not submit form, and keeps focus stable', () => {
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
    const container = document.querySelector('[data-slot="clearable-select"]');
    const trigger = screen.getByLabelText('测试下拉');
    expect(container).not.toBeNull();
    expect(container).toHaveAttribute('data-clear-visible', 'true');
    expect(container?.className).toContain('group/clearable-select');
    expect(container?.className).toContain('relative');
    expect(container?.className).toContain('hover:[&_[data-slot=select-icon]]:opacity-0');
    expect(container?.className).toContain('focus-within:[&_[data-slot=select-icon]]:opacity-0');
    expect(container?.className).toContain('[@media(hover:none)]:[&_[data-slot=select-icon]]:opacity-0');
    // 清除按钮是触发器的独立兄弟按钮（绝不嵌套），且框内绝对定位不占额外宽度
    expect(clearBtn.parentElement).toBe(container);
    expect(clearBtn.className).toContain('absolute');
    expect(clearBtn.className).toContain('inset-y-0');
    expect(clearBtn.className).toContain('my-auto');
    expect(clearBtn.className).toContain('right-1.5');
    expect(clearBtn.className).not.toContain('-translate-y-1/2');
    expect(clearBtn.className).not.toContain('translate-y-px');
    expect(clearBtn.className).toContain('[@media(hover:none)]:pointer-events-auto');
    expect(trigger.contains(clearBtn)).toBe(false);

    fireEvent.click(clearBtn);
    expect(screen.getByTestId('val')).toHaveTextContent('all');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText('测试下拉'));
    expect(screen.queryByRole('button', { name: '清除测试筛选' })).not.toBeInTheDocument();
  });

  it('ClearableSelect supports keyboard clear without opening dropdown or submitting form', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());

    function Harness() {
      const [val, setVal] = useState('1');
      return (
        <form onSubmit={onSubmit}>
          <ClearableSelect
            hasValue={val !== 'all'}
            clearLabel="清除键盘筛选"
            onClear={() => setVal('all')}
          >
            <Select value={val} onValueChange={(next) => setVal(next ?? 'all')}>
              <SelectTrigger aria-label="键盘下拉">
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

    render(<Harness />);
    const clearBtn = screen.getByRole('button', { name: '清除键盘筛选' });
    clearBtn.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('val')).toHaveTextContent('all');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText('键盘下拉'));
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

  it('extracts, normalizes, combines date/time parts and formats range trigger labels cleanly', () => {
    expect(parseLocalDateOnly('2026-02-30T10:00:00')).toBeNull();
    expect(parseLocalDateOnly('2026-12-08T14:30:45')).toEqual(new Date(2026, 11, 8, 0, 0, 0, 0));
    expect(extractLocalDatePart('2026-12-08T14:30:45')).toBe('2026-12-08');
    expect(extractLocalTimePart('2026-12-08T14:30')).toBe('14:30:00');
    expect(normalizeLocalTimeInput('09:05')).toBe('09:05:00');
    expect(normalizeLocalTimeInput('25:00:00')).toBeNull();
    expect(combineLocalDateAndTime(new Date(2026, 11, 8), '08:15')).toBe('2026-12-08T08:15:00');

    expect(formatDateRangeTriggerLabel({ start: '', end: '' })).toBe('选择日期范围');
    expect(
      formatDateRangeTriggerLabel({
        start: '2026-12-02T00:00:00',
        end: '2026-12-08T14:30:45',
      })
    ).toBe('2026-12-02 00:00:00 ~ 2026-12-08 14:30:45');
    expect(
      formatDateRangeTriggerLabel({
        start: '2026-12-08T00:00:00',
        end: '',
      })
    ).toBe('2026-12-08 00:00:00 ~ 不限');
    expect(
      formatDateRangeTriggerLabel({
        start: '2026-12-08T00:00:00',
        end: '2026-12-08T23:59:59',
        startBadInput: true,
      })
    ).toBe('时间格式无效 ~ 2026-12-08 23:59:59');
  });

  it('keeps preset ISO anchors when native time input inside popover omits zero seconds', async () => {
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
      return (
        <>
          <DateRangeFilter
            ref={ref}
            startValue={initial.start}
            endValue={initial.end}
            startIso={initial.startIso}
            endIso={initial.endIso}
            onChange={onChange}
          />
          <button
            type="button"
            onClick={() => {
              observed.draft = ref.current?.readDraft();
            }}
          >
            读取真实范围
          </button>
        </>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    const end = (await screen.findByLabelText('结束时间')) as HTMLInputElement;
    end.value = '01:30';
    fireEvent.blur(end);
    fireEvent.click(screen.getByRole('button', { name: '读取真实范围' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(observed.draft).toEqual(initial);
  });

  it('DateRangeFilter supports dual-month calendar range selection, footer HH:mm:ss time editing, integrated presets, and clearing without submitting parent form', async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const fixedNow = new Date(2026, 11, 8, 14, 30, 45, 0);

    function Harness() {
      const [range, setRange] = useState<{
        start: string;
        end: string;
        startIso?: string;
        endIso?: string;
        startBadInput: boolean;
        endBadInput: boolean;
      }>({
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
            startIso={range.startIso}
            endIso={range.endIso}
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
    const trigger = screen.getByRole('button', { name: /日期时间范围/ });
    expect(trigger).toHaveTextContent('选择日期范围');
    expect(screen.queryByRole('button', { name: '清空时间范围' })).not.toBeInTheDocument();

    // 1. 打开范围选择器弹窗：展示双月日历（上月 2026年11月 + 本月 2026年12月）及左侧快捷范围
    fireEvent.click(trigger);
    expect(await screen.findByText('2026年11月')).toBeInTheDocument();
    expect(screen.getByText('2026年12月')).toBeInTheDocument();

    // 2. 点击左侧快捷项「最近 7 天」：写入具体秒级范围并自动关闭弹窗，不提交表单
    fireEvent.click(screen.getByRole('button', { name: '最近 7 天' }));
    expect(screen.getByTestId('range-start')).toHaveTextContent('2026-12-02T00:00:00');
    expect(screen.getByTestId('range-end')).toHaveTextContent('2026-12-08T14:30:45');
    expect(screen.getByRole('button', { name: /日期时间范围/ })).toHaveTextContent(
      '2026-12-02 00:00:00 ~ 2026-12-08 14:30:45'
    );
    expect(onSubmit).not.toHaveBeenCalled();

    // 3. 重新打开弹窗微调底部开始/结束秒级时间，仅清除编辑侧锚点并更新草稿
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    const startTimeInput = (await screen.findByLabelText('开始时间')) as HTMLInputElement;
    const endTimeInput = screen.getByLabelText('结束时间') as HTMLInputElement;
    expect(startTimeInput.value).toMatch(/^00:00:00(?:\.000)?$/);
    expect(endTimeInput.value).toMatch(/^14:30:45(?:\.000)?$/);

    fireEvent.change(startTimeInput, { target: { value: '08:15:30' } });
    fireEvent.change(endTimeInput, { target: { value: '18:45:10' } });
    expect(screen.getByTestId('range-start')).toHaveTextContent('2026-12-02T08:15:30');
    expect(screen.getByTestId('range-end')).toHaveTextContent('2026-12-08T18:45:10');

    // 4. 在日历中点选新范围（12月3日 -> 12月6日）：resetOnSelect 重置新起点，二次点击补全终点默认 23:59:59
    const dec3Cell = document.querySelector<HTMLButtonElement>(
      `[data-day="${new Date(2026, 11, 3).toLocaleDateString('zh-CN')}"]`
    );
    const dec6Cell = document.querySelector<HTMLButtonElement>(
      `[data-day="${new Date(2026, 11, 6).toLocaleDateString('zh-CN')}"]`
    );
    expect(dec3Cell).not.toBeNull();
    expect(dec6Cell).not.toBeNull();
    fireEvent.click(dec3Cell!);
    expect(screen.getByTestId('range-start')).toHaveTextContent('2026-12-03T00:00:00');
    expect(screen.getByTestId('range-end')).toHaveTextContent('');
    expect(screen.getByLabelText('结束时间')).toBeDisabled();

    fireEvent.click(dec6Cell!);
    expect(screen.getByTestId('range-start')).toHaveTextContent('2026-12-03T00:00:00');
    expect(screen.getByTestId('range-end')).toHaveTextContent('2026-12-06T23:59:59');
    expect(screen.getByLabelText('结束时间')).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(onSubmit).not.toHaveBeenCalled();

    // 5. 框内右侧独立清空按钮清空草稿、不展开弹窗、不提交表单且焦点归位触发器
    const rangeTriggerWithValue = screen.getByRole('button', { name: /日期时间范围/ });
    expect(rangeTriggerWithValue.className).toContain('pr-8');
    const rangeClearBtn = screen.getByRole('button', { name: '清空时间范围' });
    expect(rangeClearBtn.className).toContain('absolute');
    expect(rangeClearBtn.className).toContain('inset-y-0');
    expect(rangeClearBtn.className).toContain('my-auto');
    expect(rangeClearBtn.className).toContain('right-1.5');
    expect(rangeClearBtn.className).not.toContain('-translate-y-1/2');
    expect(rangeClearBtn.className).not.toContain('translate-y-px');
    expect(rangeClearBtn.closest('[data-slot="date-range-filter"]')).not.toBeNull();
    expect(rangeTriggerWithValue.contains(rangeClearBtn)).toBe(false);

    fireEvent.click(rangeClearBtn);
    expect(screen.getByTestId('range-start')).toHaveTextContent('');
    expect(screen.getByTestId('range-end')).toHaveTextContent('');
    expect(screen.getByRole('button', { name: /日期时间范围/ })).toHaveTextContent('选择日期范围');
    expect(screen.getByRole('button', { name: /日期时间范围/ }).className).not.toContain('pr-8');
    expect(screen.queryByText('快捷范围')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /日期时间范围/ }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('DateRangeFilter handles single-day double click, reverse range selection, inline inversion hint, and in-popover clear keeping popover open', async () => {
    const fixedNow = new Date(2026, 11, 8, 14, 30, 45, 0);

    function Harness() {
      const [range, setRange] = useState<{
        start: string;
        end: string;
        startIso?: string;
        endIso?: string;
        startBadInput: boolean;
        endBadInput: boolean;
      }>({
        start: '',
        end: '',
        startBadInput: false,
        endBadInput: false,
      });
      return (
        <div>
          <DateRangeFilter
            startValue={range.start}
            endValue={range.end}
            startIso={range.startIso}
            endIso={range.endIso}
            startBadInput={range.startBadInput}
            endBadInput={range.endBadInput}
            getNow={() => fixedNow}
            onChange={setRange}
          />
          <span data-testid="range-start">{range.start}</span>
          <span data-testid="range-end">{range.end}</span>
        </div>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /日期时间范围/ }));
    expect(await screen.findByText('2026年12月')).toBeInTheDocument();

    const dayBtn = (day: number) =>
      document.querySelector<HTMLButtonElement>(
        `[data-day="${new Date(2026, 11, day).toLocaleDateString('zh-CN')}"]`
      )!;

    // 1. 同一天连续点两次 -> 选中单日全天 00:00:00 ~ 23:59:59
    fireEvent.click(dayBtn(5));
    fireEvent.click(dayBtn(5));
    expect(screen.getByTestId('range-start')).toHaveTextContent('2026-12-05T00:00:00');
    expect(screen.getByTestId('range-end')).toHaveTextContent('2026-12-05T23:59:59');

    // 2. 同日把开始时间调晚于结束时间 -> 弹窗底部给出即时倒挂提示
    fireEvent.change(screen.getByLabelText('开始时间'), { target: { value: '18:00:00' } });
    fireEvent.change(screen.getByLabelText('结束时间'), { target: { value: '09:00:00' } });
    expect(screen.getByText('结束时间不能早于开始时间')).toBeInTheDocument();

    // 3. 反向选择（先点 7 日再点 4 日）-> 自动排序为 12-04 ~ 12-07 且清除倒挂提示
    fireEvent.click(dayBtn(7));
    fireEvent.click(dayBtn(4));
    expect(screen.getByTestId('range-start')).toHaveTextContent('2026-12-04T00:00:00');
    expect(screen.getByTestId('range-end')).toHaveTextContent('2026-12-07T23:59:59');
    expect(screen.queryByText('结束时间不能早于开始时间')).not.toBeInTheDocument();

    // 4. 点击弹窗底部「清空」：清空起止值但保持弹窗打开以便立即重选
    fireEvent.click(screen.getByRole('button', { name: '清空' }));
    expect(screen.getByTestId('range-start')).toHaveTextContent('');
    expect(screen.getByTestId('range-end')).toHaveTextContent('');
    expect(screen.getByText('2026年12月')).toBeInTheDocument();
  });
});
