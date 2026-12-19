import { useEffect, useRef } from 'react';
import type { FieldErrors, FieldValues, Path, UseFormTrigger } from 'react-hook-form';
import { useLocale } from '@/common/i18n/I18nProvider';

function isFieldErrorLeaf(value: unknown): value is { type?: unknown; message?: unknown } {
  return (
    typeof value === 'object' &&
    value !== null &&
    ('type' in value || 'message' in value) &&
    (typeof (value as { type?: unknown }).type === 'string' ||
      typeof (value as { message?: unknown }).message === 'string')
  );
}

/**
 * 递归提取当前 react-hook-form `formState.errors` 中全部客户端校验出错的叶子字段路径，
 * 显式排除后端 422 回填的 `type: 'server'` 错误，避免切换语言时误改写服务端返回文案。
 */
export function collectClientErroredFields<TFieldValues extends FieldValues>(
  errors: FieldErrors<TFieldValues>,
  prefix = ''
): Path<TFieldValues>[] {
  const fields: Path<TFieldValues>[] = [];
  if (!errors || typeof errors !== 'object') {
    return fields;
  }

  for (const [key, value] of Object.entries(errors)) {
    if (!value || key === 'root') {
      continue;
    }
    const path = prefix ? `${prefix}.${key}` : key;
    if (isFieldErrorLeaf(value)) {
      if (value.type !== 'server') {
        fields.push(path as Path<TFieldValues>);
      }
      continue;
    }
    if (typeof value === 'object') {
      fields.push(...collectClientErroredFields(value as FieldErrors<TFieldValues>, path));
    }
  }

  return fields;
}

export interface UseRevalidateErrorsOnLocaleChangeOptions<TFieldValues extends FieldValues> {
  readonly errors: FieldErrors<TFieldValues>;
  readonly trigger: UseFormTrigger<TFieldValues>;
  /** 表单正处于异步提交中或提交锁激活时跳过自动重校验，避免干扰防重提交锁。 */
  readonly disabled?: boolean;
}

/**
 * 语言切换时的表单精准重校验 Hook：
 * - 跳过首次挂载；
 * - 提交中或提交锁激活时跳过；
 * - 仅对当前已存在客户端校验错误（`type !== 'server'`）的字段调用 `trigger(fields)`，
 *   不调用 `reset()`、不触发未出错/未触碰字段报错，完整保留用户输入与 dirty/touched 状态。
 */
export function useRevalidateErrorsOnLocaleChange<TFieldValues extends FieldValues>({
  errors,
  trigger,
  disabled = false,
}: UseRevalidateErrorsOnLocaleChangeOptions<TFieldValues>): void {
  const { locale } = useLocale();
  const prevLocaleRef = useRef(locale);
  const errorsRef = useRef(errors);
  const triggerRef = useRef(trigger);
  const disabledRef = useRef(disabled);

  useEffect(() => {
    errorsRef.current = errors;
  }, [errors]);

  useEffect(() => {
    triggerRef.current = trigger;
  }, [trigger]);

  useEffect(() => {
    disabledRef.current = disabled;
  }, [disabled]);

  useEffect(() => {
    if (prevLocaleRef.current === locale) {
      return;
    }
    prevLocaleRef.current = locale;

    if (disabledRef.current) {
      return;
    }

    const clientFields = collectClientErroredFields(errorsRef.current);
    if (clientFields.length === 0) {
      return;
    }

    void triggerRef.current(clientFields);
  }, [locale]);
}
