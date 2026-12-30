import type { AppError, ErrorCode } from '@deskbuddy/types';

/** 全部统一错误码（与 ErrorCode 联合类型一一对应） */
export const ERROR_CODES: readonly ErrorCode[] = [
  'AUTH_INVALID_KEY',
  'AUTH_NETWORK',
  'AUTH_RATE_LIMIT',
  'AUTH_QUOTA',
  'PERMISSION_DENIED',
  'PLUGIN_DISABLED',
  'PLUGIN_PARAM_INVALID',
  'PLUGIN_FAILED',
  'DOC_UNSUPPORTED',
  'DOC_PARSE_FAILED',
  'MEMORY_NOT_FOUND',
  'INTERNAL_ERROR',
  'CHAT_CANCELLED',
];

/** 各错误码默认是否可重试（技术规范 5.8） */
export const ERROR_RETRIABLE: Record<ErrorCode, boolean> = {
  AUTH_INVALID_KEY: false,
  AUTH_NETWORK: true,
  AUTH_RATE_LIMIT: true,
  AUTH_QUOTA: false,
  PERMISSION_DENIED: false,
  PLUGIN_DISABLED: false,
  PLUGIN_PARAM_INVALID: false,
  PLUGIN_FAILED: true,
  DOC_UNSUPPORTED: false,
  DOC_PARSE_FAILED: true,
  MEMORY_NOT_FOUND: false,
  INTERNAL_ERROR: false,
  CHAT_CANCELLED: false,
};

const DEFAULT_ERROR_MESSAGES: Record<ErrorCode, string> = {
  AUTH_INVALID_KEY: 'API Key 无效或未配置',
  AUTH_NETWORK: '网络连接失败，请检查网络后重试',
  AUTH_RATE_LIMIT: '模型服务繁忙，请稍后重试',
  AUTH_QUOTA: '模型额度不足',
  PERMISSION_DENIED: '没有访问该路径的权限',
  PLUGIN_DISABLED: '插件已被禁用',
  PLUGIN_PARAM_INVALID: '工具入参校验失败',
  PLUGIN_FAILED: '插件执行失败',
  DOC_UNSUPPORTED: '暂不支持解析该类型的文档',
  DOC_PARSE_FAILED: '文档解析失败',
  MEMORY_NOT_FOUND: '记忆条目不存在',
  INTERNAL_ERROR: '发生了内部错误',
  CHAT_CANCELLED: '本轮对话已取消',
};

export function defaultErrorMessage(code: ErrorCode): string {
  return DEFAULT_ERROR_MESSAGES[code] ?? '发生了内部错误';
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ERROR_RETRIABLE, value);
}

export interface BuddyErrorOptions {
  retriable?: boolean;
  details?: Record<string, unknown>;
  cause?: unknown;
}

/** 领域层统一异常：携带错误码、可重试标记与可选诊断详情 */
export class BuddyError extends Error {
  readonly code: ErrorCode;
  readonly retriable: boolean;
  readonly details?: Record<string, unknown>;
  override name = 'BuddyError';

  constructor(code: ErrorCode, message?: string, options?: BuddyErrorOptions) {
    const resolvedMessage =
      typeof message === 'string' && message.trim().length > 0 ? message : defaultErrorMessage(code);
    super(resolvedMessage, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.code = code;
    this.retriable = options?.retriable ?? ERROR_RETRIABLE[code] ?? false;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
    // 兼容部分转译目标下的原型链
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 创建可序列化的统一错误结构 */
export function createAppError(code: ErrorCode, message?: string, retriable?: boolean): AppError {
  return {
    code,
    message: message ?? defaultErrorMessage(code),
    retriable: retriable ?? ERROR_RETRIABLE[code] ?? false,
  };
}

function isAppErrorLike(value: unknown): value is { code: ErrorCode; message?: unknown; retriable?: unknown } {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown; retriable?: unknown };
  return isErrorCode(candidate.code);
}

function isAbortErrorLike(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError';
}

/**
 * 将任意抛出物规范化为 AppError。
 * - BuddyError / 形似 AppError 的对象：保留错误码与可重试标记
 * - AbortError：映射为 CHAT_CANCELLED
 * - 其他 Error / 字符串 / 未知值：使用 fallbackCode（默认 INTERNAL_ERROR）
 */
export function toAppError(error: unknown, fallbackCode: ErrorCode = 'INTERNAL_ERROR'): AppError {
  if (error instanceof BuddyError) {
    return { code: error.code, message: error.message || defaultErrorMessage(error.code), retriable: error.retriable };
  }
  if (isAppErrorLike(error)) {
    const code = error.code;
    const message = typeof error.message === 'string' && error.message.length > 0 ? error.message : defaultErrorMessage(code);
    const retriable = typeof error.retriable === 'boolean' ? error.retriable : ERROR_RETRIABLE[code];
    return { code, message, retriable };
  }
  if (isAbortErrorLike(error)) {
    const message = error instanceof Error && error.message ? error.message : defaultErrorMessage('CHAT_CANCELLED');
    return { code: 'CHAT_CANCELLED', message, retriable: ERROR_RETRIABLE.CHAT_CANCELLED };
  }
  if (error instanceof Error) {
    return {
      code: fallbackCode,
      message: error.message || defaultErrorMessage(fallbackCode),
      retriable: ERROR_RETRIABLE[fallbackCode] ?? false,
    };
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return {
      code: fallbackCode,
      message: error,
      retriable: ERROR_RETRIABLE[fallbackCode] ?? false,
    };
  }
  return {
    code: fallbackCode,
    message: defaultErrorMessage(fallbackCode),
    retriable: ERROR_RETRIABLE[fallbackCode] ?? false,
  };
}
