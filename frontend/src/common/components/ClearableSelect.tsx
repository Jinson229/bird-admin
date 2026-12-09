import { X } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { cn } from 'cn';

export interface ClearableSelectProps {
  /** 是否存在可清除的实际业务选中值（由调用方显式判断，公共组件不推断 all/none 等业务标记）。 */
  readonly hasValue: boolean;
  /** 是否允许清除（必选字段或业务上下文禁止清空时传 false）。 */
  readonly clearable?: boolean;
  /** 禁用、只读或提交中状态：为 true 时不显示且不可触发清除。 */
  readonly disabled?: boolean;
  /** 清除按钮的无障碍名称（如 "清除状态筛选"）。 */
  readonly clearLabel?: string;
  /** 点击或键盘触发清除时回调，仅修改对应受控值，不触发下拉展开或表单提交。 */
  readonly onClear: () => void;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * 业务可选下拉框一键清除包装器：
 * 将独立清除按钮置于 SelectTrigger 外部但视觉紧邻的同一容器内（杜绝按钮嵌套），
 * 有值且未禁用时显示，支持鼠标与键盘操作且清除后焦点稳定落回触发器。
 */
export function ClearableSelect({
  hasValue,
  clearable = true,
  disabled = false,
  clearLabel = '清除选择',
  onClear,
  className,
  children,
}: ClearableSelectProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const showClear = clearable && hasValue && !disabled;

  const handleClear = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || !clearable || !hasValue) {
      return;
    }
    onClear();
    // 清除后将焦点稳定归位至相邻的下拉触发器，不触发下拉展开
    const trigger = containerRef.current?.querySelector<HTMLElement>('[data-slot="select-trigger"]');
    trigger?.focus();
  };

  return (
    <div
      ref={containerRef}
      data-slot="clearable-select"
      className={cn('inline-flex items-center gap-1', className)}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {showClear ? (
        <button
          type="button"
          aria-label={clearLabel}
          onClick={handleClear}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground outline-none transition-colors hover:border-border hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
