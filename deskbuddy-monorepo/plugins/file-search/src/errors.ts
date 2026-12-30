import { ERROR_RETRIABLE, defaultErrorMessage } from '@deskbuddy/core';
import type { ErrorCode } from '@deskbuddy/types';

/** 插件内部统一异常：携带错误码、可重试标记与可选原因 */
export class FileSearchError extends Error {
  readonly code: ErrorCode;
  readonly retriable: boolean;
  override name = 'FileSearchError';

  constructor(code: ErrorCode, message?: string, options: { retriable?: boolean; cause?: unknown } = {}) {
    const resolvedMessage =
      typeof message === 'string' && message.trim().length > 0 ? message : defaultErrorMessage(code);
    super(resolvedMessage, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.code = code;
    this.retriable = options.retriable ?? ERROR_RETRIABLE[code] ?? false;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 构造“操作已取消”异常 */
export function createAbortError(message = '操作已取消'): FileSearchError {
  return new FileSearchError('CHAT_CANCELLED', message);
}

/** 从任意异常中提取 Node 风格错误码（如 ENOENT / EACCES） */
export function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/** 是否为权限类文件系统错误 */
export function isPermissionFsError(error: unknown): boolean {
  const code = getNodeErrorCode(error);
  return code === 'EACCES' || code === 'EPERM';
}

/** 是否为“路径不存在”类文件系统错误 */
export function isNotFoundFsError(error: unknown): boolean {
  const code = getNodeErrorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** 识别取消异常（内部 FileSearchError 或标准 AbortError） */
export function isAbortError(error: unknown): boolean {
  if (error instanceof FileSearchError) return error.code === 'CHAT_CANCELLED';
  if (typeof error === 'object' && error !== null) {
    const name = (error as { name?: unknown }).name;
    return name === 'AbortError';
  }
  return false;
}

export interface FsErrorMessages {
  /** 权限不足时的用户提示 */
  permission: string;
  /** 路径不存在时的用户提示 */
  notFound: string;
  /** 其他文件系统异常时的用户提示 */
  failed: string;
}

/** 将文件系统异常归类为统一的 FileSearchError */
export function toFileSearchError(error: unknown, messages: FsErrorMessages): FileSearchError {
  if (error instanceof FileSearchError) return error;
  if (isAbortError(error)) return createAbortError();
  const code = getNodeErrorCode(error);
  if (code === 'EACCES' || code === 'EPERM') {
    return new FileSearchError('PERMISSION_DENIED', messages.permission, { cause: error });
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new FileSearchError('PLUGIN_FAILED', messages.notFound, { cause: error });
  }
  if (code === 'ELOOP') {
    return new FileSearchError('PLUGIN_FAILED', '路径中的符号链接无法解析', { cause: error });
  }
  return new FileSearchError('PLUGIN_FAILED', messages.failed, { cause: error });
}
