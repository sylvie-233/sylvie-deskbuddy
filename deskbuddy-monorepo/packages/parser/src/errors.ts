import type { ErrorCode } from '@deskbuddy/types';

export interface DocumentParseErrorOptions {
  /** 覆盖默认的可重试判定 */
  retriable?: boolean;
  /** 原始异常，便于日志定位 */
  cause?: unknown;
}

/** 解析器统一错误类型：code 使用 @deskbuddy/types 的 ErrorCode 基线 */
const RETRIABLE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['DOC_PARSE_FAILED', 'INTERNAL_ERROR']);

export class DocumentParseError extends Error {
  readonly code: ErrorCode;
  readonly retriable: boolean;

  constructor(code: ErrorCode, message: string, options: DocumentParseErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'DocumentParseError';
    this.code = code;
    this.retriable = options.retriable ?? RETRIABLE_CODES.has(code);
  }
}
