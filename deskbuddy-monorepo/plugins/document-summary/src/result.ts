import type { ErrorCode, PluginError, PluginResult } from '@deskbuddy/types';

/** 构造统一错误结构 */
export function pluginError(code: ErrorCode, message: string, retriable = false): PluginError {
  return { code, message, retriable };
}

/** 构造失败的工具结果（data 固定为 null，避免敏感内容泄漏） */
export function errorResult(tool: string, error: PluginError, data: unknown = null): PluginResult {
  return {
    ok: false,
    tool,
    data,
    message: error.message,
    error,
  };
}

/** 取消结果 */
export function abortedResult(tool: string): PluginResult {
  return errorResult(tool, pluginError('CHAT_CANCELLED', '文档处理已取消'));
}
