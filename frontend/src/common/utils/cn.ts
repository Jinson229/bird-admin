import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** 合并条件类名并按 Tailwind 规则消解冲突，供 UI 原语与页面复用。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
