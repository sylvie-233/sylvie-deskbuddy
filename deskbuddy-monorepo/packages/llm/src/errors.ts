import { BuddyError } from '@deskbuddy/core';
import type { AppError, ErrorCode } from '@deskbuddy/types';

const MAX_SNIPPET_LENGTH = 240;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 压缩空白并截断文本，空文本返回空串 */
export function shortenText(text: string, maxLength = MAX_SNIPPET_LENGTH): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength)}…`;
}

function bodySnippet(bodyText: string): string {
  const shortened = shortenText(bodyText);
  return shortened.length > 0 ? shortened : '（无响应内容）';
}

function appError(code: ErrorCode, message: string, retriable: boolean): AppError {
  return { code, message, retriable };
}

/** 是否为由取消/中断引发的错误 */
export function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError';
}

function isAppErrorLike(error: unknown): error is AppError {
  if (!isRecord(error)) return false;
  return (
    typeof error.code === 'string' &&
    typeof error.message === 'string' &&
    typeof error.retriable === 'boolean'
  );
}

/** 统一的 BuddyError 构造入口（便于集中维护与核心包契约对齐） */
export function createLlmError(code: ErrorCode, message: string, retriable: boolean): BuddyError {
  return new BuddyError(code, message, { retriable });
}

/**
 * 将 AppError 结构转为 BuddyError 实例。
 * classifyHttpError / mapLlmError 对外保持纯 AppError（便于序列化与断言），
 * 客户端抛出前统一转换为可 instanceof 判断、携带堆栈的 BuddyError。
 */
export function toBuddyError(error: AppError): BuddyError {
  if (error instanceof BuddyError) return error;
  return createLlmError(error.code, error.message, error.retriable);
}

/** 请求被主动取消（AbortSignal / AbortError） */
export function createCancelledError(): BuddyError {
  return createLlmError('CHAT_CANCELLED', '模型请求已取消。', false);
}

function readHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === 'function') {
    try {
      const value = (getter as (key: string) => string | null).call(headers, name);
      return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
    } catch {
      return undefined;
    }
  }
  const record = headers as Record<string, unknown>;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === target) {
      return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
    }
  }
  return undefined;
}

function retryAfterHint(headers?: Headers): string {
  const raw = readHeader(headers, 'retry-after');
  if (!raw || !/^\d+$/.test(raw)) return '';
  return `，建议 ${raw} 秒后重试`;
}

function retryPhrase(headers?: Headers): string {
  const hint = retryAfterHint(headers);
  return hint.length > 0 ? hint : '，请稍后重试';
}

function looksLikeQuotaBody(bodyText: string): boolean {
  return /quota|insufficient[_ ]?(quota|credit|balance)|billing|credit[_ ]?balance|余额不足|额度不足|欠费|配额/i.test(
    bodyText,
  );
}

/**
 * 将 HTTP 状态码与响应体映射为统一错误：
 * - 401/403：AUTH_INVALID_KEY（不可重试）；
 * - 402：AUTH_QUOTA（不可重试）；
 * - 429：响应体提及 quota/billing 等归为 AUTH_QUOTA，否则 AUTH_RATE_LIMIT（可重试）；
 * - 400/404/422：INTERNAL_ERROR（不可重试）；
 * - 408：AUTH_NETWORK（可重试）；
 * - 5xx：AUTH_NETWORK（可重试）。
 */
export function classifyHttpError(status: number, bodyText: string, headers?: Headers): AppError {
  const snippet = bodySnippet(bodyText);
  const retry = retryPhrase(headers);

  if (status === 401 || status === 403) {
    return appError(
      'AUTH_INVALID_KEY',
      `API Key 无效或无访问权限（HTTP ${status}）：${snippet}`,
      false,
    );
  }

  if (status === 402) {
    return appError('AUTH_QUOTA', `模型账户额度不足（HTTP ${status}）：${snippet}`, false);
  }

  if (status === 429) {
    if (looksLikeQuotaBody(bodyText)) {
      return appError('AUTH_QUOTA', `模型账户额度不足（HTTP 429）：${snippet}`, false);
    }
    return appError('AUTH_RATE_LIMIT', `模型请求被限流（HTTP 429）${retry}：${snippet}`, true);
  }

  if (status === 408) {
    return appError('AUTH_NETWORK', `模型服务请求超时（HTTP 408）${retry}：${snippet}`, true);
  }

  if (status === 400 || status === 404 || status === 422) {
    return appError(
      'INTERNAL_ERROR',
      `模型请求被拒绝或接口不可用（HTTP ${status}）：${snippet}`,
      false,
    );
  }

  if (status >= 500) {
    return appError('AUTH_NETWORK', `模型服务暂时不可用（HTTP ${status}）${retry}：${snippet}`, true);
  }

  if (status >= 400) {
    return appError('INTERNAL_ERROR', `模型服务返回异常状态（HTTP ${status}）：${snippet}`, false);
  }

  return appError('INTERNAL_ERROR', `模型服务返回意外状态（HTTP ${status}）：${snippet}`, false);
}

/**
 * 将任意异常归一化为统一 AppError：
 * - 已是 AppError 结构（含 BuddyError）：保留语义；
 * - AbortError：CHAT_CANCELLED；
 * - TypeError（fetch 网络失败）：AUTH_NETWORK（可重试）；
 * - 其他：INTERNAL_ERROR（不可重试）。
 */
export function mapLlmError(error: unknown): AppError {
  if (isAppErrorLike(error)) {
    return appError(error.code, error.message, error.retriable);
  }

  if (isAbortError(error)) {
    return appError('CHAT_CANCELLED', '模型请求已取消。', false);
  }

  if (error instanceof TypeError) {
    const detail = shortenText(error.message, 160) || '网络连接异常';
    return appError('AUTH_NETWORK', `无法连接模型服务，请检查网络连接或 Base URL（${detail}）`, true);
  }

  const detail =
    error instanceof Error
      ? shortenText(error.message, 200)
      : typeof error === 'string'
        ? shortenText(error, 200)
        : '';
  return appError(
    'INTERNAL_ERROR',
    `模型调用发生内部错误${detail ? `：${detail}` : '。'}`,
    false,
  );
}
