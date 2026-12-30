/**
 * 统一错误码基线（技术规范 5.8）与统一错误结构。
 * 额外错误码为基线扩展，不影响既有语义。
 */
export type ErrorCode =
  | 'AUTH_INVALID_KEY'
  | 'AUTH_NETWORK'
  | 'AUTH_RATE_LIMIT'
  | 'AUTH_QUOTA'
  | 'PERMISSION_DENIED'
  | 'PLUGIN_DISABLED'
  | 'PLUGIN_PARAM_INVALID'
  | 'PLUGIN_FAILED'
  | 'DOC_UNSUPPORTED'
  | 'DOC_PARSE_FAILED'
  | 'MEMORY_NOT_FOUND'
  | 'INTERNAL_ERROR'
  | 'CHAT_CANCELLED';

export interface AppError {
  code: ErrorCode;
  message: string;
  retriable: boolean;
}
