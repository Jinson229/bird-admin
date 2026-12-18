/** 默认显示浏览器本地时间；运行监控可指定服务端时区以与时区字段保持一致。 */
export function formatDateTime(
  value: string | null | undefined,
  fallback = '—',
  timeZone?: string,
): string {
  if (!value) {
    return fallback;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return fallback;
  }
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${fields.year}-${fields.month}-${fields.day} ${fields.hour}:${fields.minute}:${fields.second}`;
}

/** 格式化 24 小时制「时:分」（例如 20:58），供通知卡片等紧凑时间展示使用；非法时间返回回退值。 */
export function formatTimeShort(
  value: string | null | undefined,
  fallback = '',
  timeZone?: string,
): string {
  if (!value) {
    return fallback;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return fallback;
  }
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  if (!fields.hour || !fields.minute) {
    return fallback;
  }
  return `${fields.hour}:${fields.minute}`;
}
