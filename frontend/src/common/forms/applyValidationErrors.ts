import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiValidationError } from '@/common/http/errors';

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
