import { createAppError, toAppError } from '@deskbuddy/core';
import type { AppError, ErrorCode } from '@deskbuddy/types';

/** 从任意抛出物中提取可读的错误消息 */
export function messageFromError(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; error?: unknown };
    if (typeof candidate.message === 'string' && candidate.message.trim().length > 0) {
      return candidate.message.trim();
    }
    if (typeof candidate.error === 'string' && candidate.error.trim().length > 0) {
      return candidate.error.trim();
    }
  }
  return fallback;
}

/** 构造带前缀的统一错误对象 */
export function createUiError(
  code: ErrorCode,
  error: unknown,
  prefix: string,
  retriable?: boolean,
): AppError {
  const detail = messageFromError(error, '请稍后重试');
  const message = prefix.length > 0 ? `${prefix}：${detail}` : detail;
  return createAppError(code, message, retriable);
}

/** 将任意抛出物规范化为渲染层可展示的 AppError，并确保有可读消息 */
export function toUiError(error: unknown, fallbackCode: ErrorCode = 'INTERNAL_ERROR'): AppError {
  const appError = toAppError(error, fallbackCode);
  if (typeof appError.message === 'string' && appError.message.trim().length > 0) {
    return appError;
  }
  return createAppError(appError.code, undefined, appError.retriable);
}

/** 将组件回调里的错误统一包装成 Error，便于受控组件展示错误文案 */
export function asError(error: unknown, fallbackMessage = '操作失败，请稍后重试'): Error {
  if (error instanceof Error) return error;
  return new Error(messageFromError(error, fallbackMessage));
}
