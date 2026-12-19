import { cn } from 'cn';
import { X } from 'lucide-react';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type Ref,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

export interface ClearableTextareaProps extends Omit<ComponentProps<'textarea'>, 'ref'> {
  readonly ref?: Ref<HTMLTextAreaElement>;
  /** 是否启用框内右上角一键清除（默认开启，参照 Ant Design Input.TextArea）。 */
  readonly allowClear?: boolean;
  /** 清除按钮的无障碍名称。 */
  readonly clearLabel?: string;
  /** 触发清除后回调（仅通知，不承担表单提交或查询动作）。 */
  readonly onClear?: () => void;
  /** 外层容器样式（宽度与布局类请放到此处，内部控件固定铺满容器）。 */
  readonly wrapperClassName?: string;
}

function assignRef<T>(ref: Ref<T> | undefined, node: T | null) {
  if (typeof ref === 'function') {
    ref(node);
    return;
  }
  if (ref) {
    (ref as { current: T | null }).current = node;
  }
}

/**
 * 多行可清除文本域（参照 Ant Design Input.TextArea）：
 * - 清除按钮固定在框内右上角（不随文本增高下沉），有值且未禁用/只读时常显；
 * - 右侧预留内边距避免首行文字被按钮遮挡；
 * - 通过原生 setter + 冒泡 input 事件兼容受控模式与 react-hook-form，
 *   清除后同步更新表单值与字数统计并回焦文本域，不提交表单。
 */
export function ClearableTextarea({
  ref,
  allowClear = true,
  clearLabel,
  onClear,
  wrapperClassName,
  className,
  value,
  defaultValue,
  onChange,
  disabled = false,
  readOnly = false,
  ...props
}: ClearableTextareaProps) {
  const { t } = useTranslation('common');
  const resolvedClearLabel = clearLabel ?? t('controls.clearTextarea');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isControlled = value !== undefined;
  const [uncontrolledHasValue, setUncontrolledHasValue] = useState(
    () => String(defaultValue ?? '').length > 0
  );

  useLayoutEffect(() => {
    if (isControlled) {
      return;
    }
    const hasDomValue = (textareaRef.current?.value.length ?? 0) > 0;
    setUncontrolledHasValue((prev) => (prev === hasDomValue ? prev : hasDomValue));
  }, [isControlled]);

  const setMergedRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      textareaRef.current = node;
      assignRef(ref, node);
    },
    [ref]
  );

  const hasValue = isControlled ? String(value ?? '').length > 0 : uncontrolledHasValue;
  const showClear = allowClear && hasValue && !disabled && !readOnly;

  const handleClear = () => {
    if (!showClear) {
      return;
    }
    const element = textareaRef.current;
    if (!element) {
      return;
    }
    const nativeSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value'
    )?.set;
    if (nativeSetter) {
      nativeSetter.call(element, '');
    } else {
      element.value = '';
    }
    element.dispatchEvent(new Event('input', { bubbles: true }));
    if (!isControlled) {
      setUncontrolledHasValue(false);
    }
    onClear?.();
    element.focus();
  };

  return (
    <div
      data-slot="clearable-textarea"
      className={cn('relative flex w-full', wrapperClassName)}
    >
      <Textarea
        {...props}
        ref={setMergedRef}
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => {
          if (!isControlled) {
            setUncontrolledHasValue(event.currentTarget.value.length > 0);
          }
          onChange?.(event);
        }}
        className={cn(showClear && 'pr-7', className)}
      />
      {showClear ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={resolvedClearLabel}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={handleClear}
          className="absolute right-1.5 top-1.5 z-10 size-5 rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:not-aria-[haspopup]:translate-y-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
