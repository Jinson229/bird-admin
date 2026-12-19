import { cn } from 'cn';
import { X } from 'lucide-react';
import { useRef, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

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
 * 业务可选下拉框框内一键清除包装器（参照 Ant Design Select）：
 * - 采用 relative 容器 + 框内右侧绝对定位独立兄弟按钮（杜绝按钮嵌套、总宽度恒定无抖动）；
 * - 有值且未禁用时常态保持原下拉箭头，悬停或键盘聚焦时原地切换为 ×（触屏无 hover 直接显示 ×）；
 * - 点击或键盘触发清除后仅清空值并将焦点归位至下拉触发器，不展开下拉或提交表单。
 */
export function ClearableSelect({
  hasValue,
  clearable = true,
  disabled = false,
  clearLabel,
  onClear,
  className,
  children,
}: ClearableSelectProps) {
  const { t } = useTranslation('common');
  const resolvedClearLabel = clearLabel ?? t('controls.clearSelect');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const showClear = clearable && hasValue && !disabled;

  const handleClear = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!showClear) {
      return;
    }
    onClear();
    // 清除后将焦点稳定归位至下拉触发器，不触发下拉展开
    const trigger = containerRef.current?.querySelector<HTMLElement>(
      '[data-slot="select-trigger"]'
    );
    trigger?.focus();
  };

  return (
    <div
      ref={containerRef}
      data-slot="clearable-select"
      data-clear-visible={showClear ? 'true' : undefined}
      className={cn(
        'group/clearable-select relative inline-flex items-center',
        // 桌面端悬停或键盘聚焦时隐藏原下拉箭头；触屏无 hover 设备有值时直接隐藏原箭头让位给清除按钮
        showClear &&
          'hover:[&_[data-slot=select-icon]]:opacity-0 focus-within:[&_[data-slot=select-icon]]:opacity-0 [@media(hover:none)]:[&_[data-slot=select-icon]]:opacity-0',
        className
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {showClear ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={resolvedClearLabel}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={handleClear}
          className={cn(
            'absolute inset-y-0 right-1.5 z-10 my-auto size-5 rounded-sm text-muted-foreground transition-[opacity,color,background-color] hover:bg-muted hover:text-foreground active:not-aria-[haspopup]:translate-y-0',
            // 常态隐匿不挡点击，悬停/键盘聚焦或无 hover 触屏设备显现并可交互
            'pointer-events-none opacity-0',
            'group-hover/clearable-select:pointer-events-auto group-hover/clearable-select:opacity-100',
            'group-focus-within/clearable-select:pointer-events-auto group-focus-within/clearable-select:opacity-100',
            '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100'
          )}
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
