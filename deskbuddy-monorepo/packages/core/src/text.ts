import type { ChatMessage } from '@deskbuddy/types';
import { LIMITS } from './constants';

export interface TruncateTextResult {
  text: string;
  truncated: boolean;
}

/**
 * 按字符上限截断文本。
 * - 长度不超过上限时原样返回；
 * - 超出时截取前 maxChars 个字符；
 * - maxChars <= 0 时返回空串。
 */
export function truncateText(text: string, maxChars: number): TruncateTextResult {
  if (typeof text !== 'string') {
    return { text: '', truncated: false };
  }
  const limit = Number.isFinite(maxChars) ? Math.floor(maxChars) : 0;
  if (limit <= 0) {
    return { text: '', truncated: text.length > 0 };
  }
  if (text.length <= limit) {
    return { text, truncated: false };
  }
  return { text: text.slice(0, limit), truncated: true };
}

/** 统计一组消息的正文总字符数 */
export function countMessageChars(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const message of messages) {
    if (message && typeof message.content === 'string') {
      total += message.content.length;
    }
  }
  return total;
}

export interface TruncateHistoryOptions {
  /** 最多保留的最近非系统消息条数，默认 LIMITS.historyKeepCount */
  maxCount?: number;
  /** 保留消息的总字符上限，默认 LIMITS.maxRequestChars */
  maxChars?: number;
}

/**
 * 裁剪对话历史（不修改入参）：
 * 1. 仅保留最近的非系统消息（system 由调用方单独装配），最多 maxCount 条；
 * 2. 若总字符数超出 maxChars，则从最旧的消息开始丢弃，至少保留最新一条；
 * 3. 最新一条自身超长时按预算截断其正文。
 */
export function truncateHistory(
  messages: ChatMessage[],
  options: TruncateHistoryOptions = {},
): ChatMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) {
    return [];
  }
  const maxCount = Number.isFinite(options.maxCount) ? Math.max(0, Math.floor(options.maxCount ?? LIMITS.historyKeepCount)) : LIMITS.historyKeepCount;
  const maxChars = Number.isFinite(options.maxChars)
    ? Math.max(0, Math.floor(options.maxChars ?? LIMITS.maxRequestChars))
    : LIMITS.maxRequestChars;

  if (maxCount === 0) {
    return [];
  }

  const nonSystem = messages.filter((message) => message && message.role !== 'system');
  if (nonSystem.length === 0) {
    return [];
  }

  // 取最近 maxCount 条（最多复制一次，不修改原数组）
  const selected = nonSystem.length > maxCount ? nonSystem.slice(nonSystem.length - maxCount) : [...nonSystem];

  let total = countMessageChars(selected);
  let start = 0;
  while (total > maxChars && selected.length - start > 1) {
    const dropped = selected[start];
    if (dropped && typeof dropped.content === 'string') {
      total -= dropped.content.length;
    }
    start += 1;
  }

  let result = selected.slice(start);
  if (result.length === 1 && total > maxChars) {
    const newest = result[0];
    if (newest) {
      const truncated = truncateText(newest.content, maxChars);
      result = [{ ...newest, content: truncated.text }];
    }
  }
  return result;
}
