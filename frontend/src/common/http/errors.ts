/**
 * 前端统一接口异常基类，携带 HTTP 状态码、业务错误码与服务端响应头 X-Request-Id。
 */
export class ApiError extends Error {
  status: number;
  code: number;
  requestId: string | null;

  constructor(message: string, status: number, code: number, requestId: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export class ApiAuthError extends ApiError {
  constructor(message = 'Unauthorized', code = 40100, requestId: string | null = null) {
    super(message, 401, code, requestId);
    this.name = 'ApiAuthError';
  }
}

export class ApiForbiddenError extends ApiError {
  constructor(message = 'Forbidden', code = 40300, requestId: string | null = null) {
    super(message, 403, code, requestId);
    this.name = 'ApiForbiddenError';
  }
}

export class ApiValidationError extends ApiError {
  errors: Record<string, string[]>;

  constructor(
    message = 'Validation failed',
    errors: Record<string, string[]> = {},
    code = 42200,
    requestId: string | null = null
  ) {
    super(message, 422, code, requestId);
    this.name = 'ApiValidationError';
    this.errors = errors;
  }
}
