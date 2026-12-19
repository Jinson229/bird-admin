import { i18n } from '@/common/i18n';

/**
 * 日志时间范围快捷计算、严格本地日历校验与整秒带时区 ISO 8601 序列化纯函数：
 * - 整秒截断采用纯毫秒时间戳取整（Math.floor(ms / 1000) * 1000），在夏令时（DST）秋季重复小时中
 *   完整保留原始真实 UTC 时刻与偏移（例如 America/New_York 2026-11-01T01:30:45-05:00 绝不退化为 -04:00）；
 * - 快捷范围同时返回用于日期时间范围选择器展示的本地字符串及精确整秒带偏移 ISO 锚点（startIso/endIso），
 *   仅在用户手改某端日期或时间时才重新按本地日历解析该端；
 * - 过去完整周期（昨天/上周/上月）结束边界采用下一周期起点减 1 秒（正常日末 23:59:59）；
 * - 最近 N 天包含今天（today - (N - 1) 日 00:00:00 至 now）。
 */

export type DateRangePresetKey =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'last_7_days'
  | 'last_30_days';

export interface DateRangePresetOption {
  readonly key: DateRangePresetKey;
  readonly label: string;
}

export const DATE_RANGE_PRESETS: readonly DateRangePresetOption[] = [
  { key: 'today', label: '今天' },
  { key: 'yesterday', label: '昨天' },
  { key: 'this_week', label: '本周' },
  { key: 'last_week', label: '上周' },
  { key: 'this_month', label: '本月' },
  { key: 'last_month', label: '上月' },
  { key: 'last_7_days', label: '最近 7 天' },
  { key: 'last_30_days', label: '最近 30 天' },
];

export interface LocalDateRangeStrings {
  /** 供日期时间范围选择器展示与编辑的本地开始时间（YYYY-MM-DDTHH:mm:ss）。 */
  readonly start: string;
  /** 供日期时间范围选择器展示与编辑的本地结束时间（YYYY-MM-DDTHH:mm:ss）。 */
  readonly end: string;
  /** 快捷计算时保留真实时刻与夏令时偏移的精确整秒 ISO 8601 开始时间。 */
  readonly startIso: string;
  /** 快捷计算时保留真实时刻与夏令时偏移的精确整秒 ISO 8601 结束时间。 */
  readonly endIso: string;
}

function pad2(num: number): string {
  return String(num).padStart(2, '0');
}

/** 通过毫秒时间戳取整截断至整秒，严禁重拼本地年月日以免夏令时秋季重复小时发生偏移漂移。 */
function truncateToWholeSecond(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 1000) * 1000);
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 0, 0, 0, 0);
}

function subtractOneSecond(date: Date): Date {
  return new Date(date.getTime() - 1000);
}

/** 将本地 Date 格式化为日历日期字符串（YYYY-MM-DD）。 */
export function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 将本地 Date 格式化为秒级 datetime-local 输入值（YYYY-MM-DDTHH:mm:ss）。 */
export function formatLocalDateTimeInput(date: Date): string {
  return `${formatLocalDate(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** 校验并归一化时间文本（HH:mm 或 HH:mm:ss[.SSS]）为标准 HH:mm:ss。 */
export function normalizeLocalTimeInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] !== undefined ? Number(match[3]) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  return `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
}

/** 从本地日期或日期时间字符串中严格解析本地日历日期（零点 Date），供日历组件高亮回显。 */
export function parseLocalDateOnly(raw: string): Date | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/.exec(trimmed);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const parsed = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

/** 提取本地日期时间字符串中的标准日历日期（YYYY-MM-DD）。 */
export function extractLocalDatePart(raw: string): string | null {
  const date = parseLocalDateOnly(raw);
  return date ? formatLocalDate(date) : null;
}

/** 提取本地日期时间字符串中的标准时分秒（HH:mm:ss）。 */
export function extractLocalTimePart(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const match = /^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)$/.exec(trimmed);
  if (!match?.[1]) {
    return null;
  }
  return normalizeLocalTimeInput(match[1]);
}

/** 将日历日期（Date 或 YYYY-MM-DD）与时分秒（HH:mm[:ss]）组合为 YYYY-MM-DDTHH:mm:ss。 */
export function combineLocalDateAndTime(date: Date | string, time: string): string | null {
  const dateStr = typeof date === 'string' ? extractLocalDatePart(date) : formatLocalDate(date);
  const normalizedTime = normalizeLocalTimeInput(time);
  if (!dateStr || !normalizedTime) {
    return null;
  }
  return `${dateStr}T${normalizedTime}`;
}

function formatTriggerEndpoint(value: string, isBad?: boolean): string | null {
  if (isBad) {
    return i18n.t('common:dateRange.invalidEndpoint');
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    return null;
  }
  const datePart = extractLocalDatePart(trimmed);
  const timePart = extractLocalTimePart(trimmed);
  if (datePart && timePart) {
    return `${datePart} ${timePart}`;
  }
  return trimmed;
}

/** 格式化日期范围选择器触发按钮展示文案（完整呈现具体秒级起止时间）。 */
export function formatDateRangeTriggerLabel(options: {
  readonly start: string;
  readonly end: string;
  readonly startBadInput?: boolean;
  readonly endBadInput?: boolean;
}): string {
  const startLabel = formatTriggerEndpoint(options.start, options.startBadInput);
  const endLabel = formatTriggerEndpoint(options.end, options.endBadInput);
  if (!startLabel && !endLabel) {
    return i18n.t('common:dateRange.placeholder');
  }
  const unlimited = i18n.t('common:dateRange.unlimited');
  return `${startLabel ?? unlimited} ~ ${endLabel ?? unlimited}`;
}

/**
 * 将 Date 格式化为精确到整秒、带明确本地时区偏移的 ISO 8601（例如 2026-11-01T01:30:45-05:00），
 * 完整保留夏令时重复小时的真实时刻与偏移，且不含小数秒，与后端 AuditTimeRangeValidator 100% 对齐。
 */
export function formatIsoWithLocalOffset(date: Date): string {
  const whole = truncateToWholeSecond(date);
  const offsetMinutes = -whole.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const offsetHours = Math.floor(absMinutes / 60);
  const offsetMins = absMinutes % 60;

  return `${formatLocalDateTimeInput(whole)}${sign}${pad2(offsetHours)}:${pad2(offsetMins)}`;
}

/**
 * 严格按本地日历解析 datetime-local / Y-m-d H:i:s 输入字符串；
 * 拒绝 2026-02-30 等不存在的日历日期或越界时分秒（含春季 DST 跳过的本地不存在时刻），
 * 合法时返回截断至整秒的本地 Date（自定义输入遇秋季重复小时按 JS Date 默认首次出现解释）。
 */
export function parseStrictLocalDateTime(raw: string): Date | null {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/.exec(
    trimmed
  );
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const parsed = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hour ||
    parsed.getMinutes() !== minute ||
    parsed.getSeconds() !== second
  ) {
    return null;
  }

  return parsed;
}

function parseExplicitIsoInstant(iso: string | undefined): Date | null {
  if (!iso || iso.trim() === '') {
    return null;
  }
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : truncateToWholeSecond(parsed);
}

/**
 * 基于单次传入的本地时间 now 计算 8 种快捷日期范围，返回显示字符串及精确整秒带偏移 ISO 锚点。
 */
export function computeDateRangePreset(
  preset: DateRangePresetKey,
  now: Date = new Date()
): LocalDateRangeStrings {
  const anchor = truncateToWholeSecond(now);
  const todayStart = startOfLocalDay(anchor);
  // 将 JS getDay() (0=周日..6=周六) 映射为以周一为起点的偏移量 (0=周一..6=周日)
  const daysSinceMonday = (anchor.getDay() + 6) % 7;
  const thisWeekStart = addLocalDays(todayStart, -daysSinceMonday);
  const thisMonthStart = new Date(anchor.getFullYear(), anchor.getMonth(), 1, 0, 0, 0, 0);

  let start: Date;
  let end: Date;

  switch (preset) {
    case 'today':
      start = todayStart;
      end = anchor;
      break;
    case 'yesterday':
      start = addLocalDays(todayStart, -1);
      end = subtractOneSecond(todayStart);
      break;
    case 'this_week':
      start = thisWeekStart;
      end = anchor;
      break;
    case 'last_week':
      start = addLocalDays(thisWeekStart, -7);
      end = subtractOneSecond(thisWeekStart);
      break;
    case 'this_month':
      start = thisMonthStart;
      end = anchor;
      break;
    case 'last_month':
      start = new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1, 0, 0, 0, 0);
      end = subtractOneSecond(thisMonthStart);
      break;
    case 'last_7_days':
      start = addLocalDays(todayStart, -6);
      end = anchor;
      break;
    case 'last_30_days':
      start = addLocalDays(todayStart, -29);
      end = anchor;
      break;
  }

  return {
    start: formatLocalDateTimeInput(start),
    end: formatLocalDateTimeInput(end),
    startIso: formatIsoWithLocalOffset(start),
    endIso: formatIsoWithLocalOffset(end),
  };
}

export type DateRangeValidationResult =
  | { readonly ok: true; readonly startTime?: string; readonly endTime?: string }
  | { readonly ok: false; readonly error: string };

/**
 * 校验起止本地时间输入（兼容单边范围、空范围、浏览器 badInput、严格日历合法性及快捷范围精确 DST 锚点），
 * 通过真实 UTC 毫秒时刻比较拒绝倒挂范围，并输出带时区整秒 ISO 8601 查询参数。
 */
export function validateAndSerializeDateRange(options: {
  readonly startInput: string;
  readonly endInput: string;
  readonly startIso?: string;
  readonly endIso?: string;
  readonly startBadInput?: boolean;
  readonly endBadInput?: boolean;
}): DateRangeValidationResult {
  if (options.startBadInput) {
    return { ok: false, error: i18n.t('common:dateRange.errors.invalidStart') };
  }
  if (options.endBadInput) {
    return { ok: false, error: i18n.t('common:dateRange.errors.invalidEnd') };
  }

  const trimmedStart = options.startInput.trim();
  const trimmedEnd = options.endInput.trim();

  let startDate: Date | null = null;
  let startSerialized: string | undefined;
  if (trimmedStart !== '') {
    const anchored = parseExplicitIsoInstant(options.startIso);
    if (anchored !== null) {
      startDate = anchored;
      startSerialized = formatIsoWithLocalOffset(anchored);
    } else {
      startDate = parseStrictLocalDateTime(trimmedStart);
      if (startDate === null) {
        return { ok: false, error: i18n.t('common:dateRange.errors.invalidStartDate') };
      }
      startSerialized = formatIsoWithLocalOffset(startDate);
    }
  }

  let endDate: Date | null = null;
  let endSerialized: string | undefined;
  if (trimmedEnd !== '') {
    const anchored = parseExplicitIsoInstant(options.endIso);
    if (anchored !== null) {
      endDate = anchored;
      endSerialized = formatIsoWithLocalOffset(anchored);
    } else {
      endDate = parseStrictLocalDateTime(trimmedEnd);
      if (endDate === null) {
        return { ok: false, error: i18n.t('common:dateRange.errors.invalidEndDate') };
      }
      endSerialized = formatIsoWithLocalOffset(endDate);
    }
  }

  if (startDate !== null && endDate !== null && startDate.getTime() > endDate.getTime()) {
    return { ok: false, error: i18n.t('common:dateRange.errors.startAfterEnd') };
  }

  return {
    ok: true,
    startTime: startSerialized,
    endTime: endSerialized,
  };
}
