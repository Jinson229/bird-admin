import type { ReactNode } from 'react';
import { toast, type ExternalToast } from 'sonner';

export interface NotifyOptions {
  readonly id?: string | number;
  readonly description?: ReactNode;
  readonly duration?: number;
  readonly action?: ExternalToast['action'];
  readonly cancel?: ExternalToast['cancel'];
}

export interface NotifyPromiseMessages<T> {
  readonly loading: ReactNode;
  readonly success: ReactNode | ((data: T) => ReactNode);
  readonly error: ReactNode | ((error: unknown) => ReactNode);
}

/**
 * 全站统一的非阻塞右上角消息提示服务（基于 shadcn/ui Sonner Toaster）：
 * - 统一封装 success / info / warning / error / loading / promise / dismiss，避免业务代码散落直连第三方包；
 * - 支持稳定 id 去重（例如并发 401 会话过期或连续点击刷新），防止同语义消息刷屏堆叠。
 */
export const notify = {
  success(message: ReactNode, options?: NotifyOptions) {
    return toast.success(message, options);
  },
  info(message: ReactNode, options?: NotifyOptions) {
    return toast.info(message, options);
  },
  warning(message: ReactNode, options?: NotifyOptions) {
    return toast.warning(message, options);
  },
  error(message: ReactNode, options?: NotifyOptions) {
    return toast.error(message, options);
  },
  loading(message: ReactNode, options?: NotifyOptions) {
    return toast.loading(message, options);
  },
  promise<T>(promise: Promise<T> | (() => Promise<T>), messages: NotifyPromiseMessages<T>) {
    return toast.promise(promise, messages);
  },
  dismiss(id?: string | number) {
    return toast.dismiss(id);
  },
};
