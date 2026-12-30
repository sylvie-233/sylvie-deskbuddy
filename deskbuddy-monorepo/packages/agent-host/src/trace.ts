import type { PluginResult } from '@deskbuddy/types';

/** 敏感字段名匹配：命中后值统一替换为 '***' */
const SENSITIVE_KEY_PATTERN = /apikey|api_key|authorization|token|secret|password/i;

const REDACT_MAX_DEPTH = 6;
const TRACE_MAX_DEPTH = 64;
const TRACE_MAX_OBJECT_KEYS = 30;
const TRUNCATED_SUFFIX = '…[truncated]';

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isErrorLike(value: unknown): value is Error {
  return value instanceof Error;
}

function normalizeLimit(value: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function truncateString(text: string, maxString: number): string {
  if (text.length <= maxString) return text;
  return `${text.slice(0, maxString)}${TRUNCATED_SUFFIX}`;
}

function errorToRecord(error: Error): Record<string, unknown> {
  const record: Record<string, unknown> = {
    name: error.name,
    message: error.message,
  };
  if (typeof error.stack === 'string') record.stack = error.stack;
  // 保留挂在 Error 上的自定义可枚举字段（如 code）
  for (const key of Object.keys(error)) {
    if (key === 'name' || key === 'message' || key === 'stack') continue;
    record[key] = (error as unknown as Record<string, unknown>)[key];
  }
  return record;
}

function redactInner(value: unknown, depth: number): unknown {
  if (depth > REDACT_MAX_DEPTH) return '[max-depth]';
  if (value === null || value === undefined) return value;

  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'number' || valueType === 'boolean') return value;
  if (valueType === 'bigint') return (value as bigint).toString();
  if (valueType === 'symbol' || valueType === 'function') return `[${valueType}]`;

  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? value.toISOString() : String(value);
  }
  if (isErrorLike(value)) {
    return redactInner(errorToRecord(value), depth + 1);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactInner(item, depth + 1));
  }
  if (isRecordLike(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = '***';
      } else {
        result[key] = redactInner(child, depth + 1);
      }
    }
    return result;
  }
  return String(value);
}

/**
 * 递归脱敏：对象中键名命中 apiKey / api_key / authorization / token / secret / password
 * 的值一律替换为 '***'；支持数组、Error、Date 与深度上限（6 层），不修改入参。
 */
export function redactSecrets(value: unknown): unknown {
  return redactInner(value, 0);
}

function truncateInner(value: unknown, depth: number, maxString: number, maxItems: number): unknown {
  if (depth > TRACE_MAX_DEPTH) return '[max-depth]';
  if (typeof value === 'string') return truncateString(value, maxString);
  if (value === null || value === undefined) return value;

  const valueType = typeof value;
  if (valueType === 'number' || valueType === 'boolean') return value;
  if (valueType === 'bigint') return (value as bigint).toString();
  if (valueType === 'symbol' || valueType === 'function') return `[${valueType}]`;

  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? value.toISOString() : String(value);
  }
  if (isErrorLike(value)) {
    return truncateInner(errorToRecord(value), depth + 1, maxString, maxItems);
  }
  if (Array.isArray(value)) {
    const total = value.length;
    if (total > maxItems) {
      const sliced = value
        .slice(0, maxItems)
        .map((item) => truncateInner(item, depth + 1, maxString, maxItems));
      sliced.push(`…[truncated ${total - maxItems} items]`);
      return sliced;
    }
    return value.map((item) => truncateInner(item, depth + 1, maxString, maxItems));
  }
  if (isRecordLike(value)) {
    const keys = Object.keys(value).slice(0, TRACE_MAX_OBJECT_KEYS);
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      result[key] = truncateInner(value[key], depth + 1, maxString, maxItems);
    }
    return result;
  }
  return String(value);
}

/**
 * 深拷贝并截断用于轨迹记录的值：
 * - 超长字符串截断并追加 '…[truncated]'；
 * - 超长数组保留前 maxItems 项并追加截断标记；
 * - 对象最多保留 30 个键；
 * - 对 Error / Date / BigInt 做安全转换，不修改入参。
 */
export function truncateForTrace(value: unknown, maxString = 1000, maxItems = 12): unknown {
  return truncateInner(value, 0, normalizeLimit(maxString, 1000), normalizeLimit(maxItems, 12));
}

function stableNormalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stableNormalize(item));
  if (isRecordLike(value)) {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      result[key] = stableNormalize(value[key]);
    }
    return result;
  }
  return value;
}

function safeJsonStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' ? text : '';
  } catch {
    return String(value);
  }
}

function limitLength(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  return `${text.slice(0, max - 1)}…`;
}

/**
 * 工具参数摘要：先脱敏与截断，再按稳定键序序列化，最终不超过 300 字符。
 */
export function summarizeArgs(args: unknown): string {
  const redacted = redactSecrets(args);
  const truncated = truncateForTrace(redacted);
  const prepared = truncated === undefined ? {} : stableNormalize(truncated);
  return limitLength(safeJsonStringify(prepared), 300);
}

/**
 * 工具结果摘要：'ok: message' 或 'error[CODE]: message'，不超过 300 字符。
 */
export function summarizeResult(result: PluginResult): string {
  if (!isRecordLike(result)) return 'error[PLUGIN_FAILED]';
  const message = typeof result.message === 'string' ? result.message : '';
  if (result.ok === true) {
    return limitLength(message.length > 0 ? `ok: ${message}` : 'ok', 300);
  }
  const error = isRecordLike(result.error) ? result.error : undefined;
  const code =
    typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'PLUGIN_FAILED';
  const detail =
    typeof error?.message === 'string' && error.message.length > 0 ? error.message : message;
  return limitLength(detail.length > 0 ? `error[${code}]: ${detail}` : `error[${code}]`, 300);
}

/**
 * 文本脱敏辅助：遮蔽常见密钥形式与显式传入的密钥原文（如设置中的 apiKey）。
 * 用于轨迹、日志与错误文案，避免密钥泄漏。
 */
export function scrubSensitiveText(text: string, extraSecret?: string): string {
  if (typeof text !== 'string' || text.length === 0) return '';
  let result = text;
  if (typeof extraSecret === 'string' && extraSecret.length >= 4) {
    result = result.split(extraSecret).join('***');
  }
  result = result.replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***');
  result = result.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***');
  result = result.replace(
    /(["']?(?:api[_-]?key|access[_-]?token|token|secret|password|authorization)["']?\s*[:=]\s*["']?)([^"'\s,;}]+)/gi,
    '$1***',
  );
  return result;
}
