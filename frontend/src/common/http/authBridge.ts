import type { ApiAuthError } from './errors';

/**
 * HTTP Client 与 AuthProvider 之间的显式桥接层，避免模块间循环导入。
 * onUnauthorized 额外透传发起请求时的令牌快照，便于会话层按世代丢弃旧会话迟到的 401。
 */
export interface HttpAuthBridgeBinding {
  getToken: () => string | null;
  onUnauthorized: (error: ApiAuthError, requestToken: string | null) => void;
}

let activeBinding: HttpAuthBridgeBinding | null = null;

export function bindHttpAuthBridge(binding: HttpAuthBridgeBinding): () => void {
  activeBinding = binding;
  return () => {
    if (activeBinding === binding) {
      activeBinding = null;
    }
  };
}

export function getBoundAuthToken(): string | null {
  return activeBinding?.getToken() ?? null;
}

export function notifyBoundUnauthorized(error: ApiAuthError, requestToken: string | null): void {
  activeBinding?.onUnauthorized(error, requestToken);
}
