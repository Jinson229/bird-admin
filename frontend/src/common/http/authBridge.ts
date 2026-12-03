import type { ApiAuthError } from './errors';

export interface HttpAuthBridgeBinding {
  getToken: () => string | null;
  onUnauthorized: (error: ApiAuthError) => void;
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

export function notifyBoundUnauthorized(error: ApiAuthError): void {
  activeBinding?.onUnauthorized(error);
}
