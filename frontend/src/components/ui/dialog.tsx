import { X } from 'lucide-react';
import { useEffect, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/common/utils/cn';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 阻止通过 ESC、点击遮罩与右上角关闭按钮关闭弹窗（用于写操作提交进行中防重提交）。 */
  preventClose?: boolean;
  children: ReactNode;
}

/** 轻量无障碍模态对话框原语：支持 ESC 键与点击遮罩关闭，提交期间可通过 preventClose 统一拦截全部关闭入口。 */
export function Dialog({ open, onOpenChange, preventClose = false, children }: DialogProps) {
  useEffect(() => {
    if (!open || preventClose) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, preventClose, onOpenChange]);

  if (!open) {
    return null;
  }

  const handleClose = () => {
    if (preventClose) {
      return;
    }
    onOpenChange(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        data-testid="dialog-backdrop"
        className="fixed inset-0 bg-background/80 backdrop-blur-xs"
        aria-hidden="true"
        onClick={handleClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-50 w-full max-w-lg rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
      >
        <button
          type="button"
          aria-label="关闭弹窗"
          disabled={preventClose}
          onClick={handleClose}
          className="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-30"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
        {children}
      </div>
    </div>
  );
}

export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col space-y-1.5 text-left', className)} {...props} />;
}

export function DialogTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-lg font-semibold leading-none tracking-tight', className)} {...props} />;
}

export function DialogDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-sm text-muted-foreground', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mt-6 flex justify-end gap-2', className)} {...props} />;
}
