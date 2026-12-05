import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiValidationError } from '@/common/http/errors';

/**
 * 将后端 HTTP 422 返回的字段级 errors 明细回填到 react-hook-form 对应表单字段。
 */
export function applyApiValidationErrors<TFieldValues extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<TFieldValues>
): boolean {
  if (!(error instanceof ApiValidationError)) {
    return false;
  }

  let applied = false;
  for (const [field, messages] of Object.entries(error.errors)) {
    const firstMessage = messages[0];
    if (!firstMessage) {
      continue;
    }
    setError(field as Path<TFieldValues>, {
      type: 'server',
      message: firstMessage,
    });
    applied = true;
  }

  return applied;
}
