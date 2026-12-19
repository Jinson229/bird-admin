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
import { Input } from '@/components/ui/input';

export interface ClearableInputProps extends Omit<ComponentProps<'input'>, 'ref'> {
  readonly ref?: Ref<HTMLInputElement>;
  /** 是否启用框内右侧一键清除（默认开启，参照 Ant Design allowClear）。 */
  readonly allowClear?: boolean;
  /** 清除按钮的无障碍名称。 */
  readonly clearLabel?: string;
  /** 触发清除后回调（仅通知，不承担表单提交或查询动作）。 */
  readonly onClear?: () => void;
  /** 外层容器样式（筛选栏宽度类请放到此处，内部控件固定铺满容器）。 */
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
 * 单行可清除输入框（参照 Ant Design Input / Input.Password 的框内右侧一键清除）：
 * - 有值（含空格）且未禁用/只读时常显清除按钮，右侧预留内边距避免遮挡文字且总宽度恒定；
 * - 点击清除前阻止输入框失焦（避免触发一帧必填校验闪烁），清除后回焦输入框且不提交表单；
 * - 通过原生 setter + 冒泡 input 事件同时兼容受控模式与 react-hook-form register()；
 * - type="search" 隐藏浏览器原生清除图标，避免出现双 ×。
 */
export function ClearableInput({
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
  type,
  ...props
}: ClearableInputProps) {
  const { t } = useTranslation('common');
  const resolvedClearLabel = clearLabel ?? t('controls.clearInput');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isControlled = value !== undefined;
  const [uncontrolledHasValue, setUncontrolledHasValue] = useState(
    () => String(defaultValue ?? '').length > 0
  );

  useLayoutEffect(() => {
    if (isControlled) {
      return;
    }
    const hasDomValue = (inputRef.current?.value.length ?? 0) > 0;
    setUncontrolledHasValue((prev) => (prev === hasDomValue ? prev : hasDomValue));
  }, [isControlled]);

  const setMergedRef = useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node;
      assignRef(ref, node);
    },
    [ref]
  );

  const hasValue = isControlled ? String(value ?? '').length > 0 : uncontrolledHasValue;
  const showClear = allowClear && hasValue && !disabled && !readOnly;
  const isSearch = type === 'search';

  const handleClear = () => {
    if (!showClear) {
      return;
    }
    const element = inputRef.current;
    if (!element) {
      return;
    }
    const nativeSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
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
      data-slot="clearable-input"
      className={cn('relative flex w-full items-center', wrapperClassName)}
    >
      <Input
        {...props}
        ref={setMergedRef}
        type={type}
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
        className={cn(
          showClear && 'pr-7',
          isSearch &&
            '[&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden',
          className
        )}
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
          className="absolute inset-y-0 right-1 z-10 my-auto size-5 rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:not-aria-[haspopup]:translate-y-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
