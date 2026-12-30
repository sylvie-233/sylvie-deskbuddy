import { ERROR_RETRIABLE, defaultErrorMessage } from '@deskbuddy/core';
import type { ErrorCode, PluginResult } from '@deskbuddy/types';

/** 构造统一失败结果：data 为 null，message 与 error.message 保持一致 */
export function errorResult(
  tool: string,
  code: ErrorCode,
  message?: string,
  retriable?: boolean,
): PluginResult<null> {
  const text = typeof message === 'string' && message.trim().length > 0 ? message : defaultErrorMessage(code);
  return {
    ok: false,
    tool,
    data: null,
    message: text,
    error: {
      code,
      message: text,
      retriable: retriable ?? ERROR_RETRIABLE[code] ?? false,
    },
  };
}

/** 将 schema 校验问题整理成用户可读的中文提示（取第一条，避免过长） */
export function formatValidationIssues(issues: { path: string; message: string }[]): string {
  const first = issues[0];
  if (!first) return '工具参数不合法';
  return `工具参数不合法：${first.path} ${first.message}`;
}
