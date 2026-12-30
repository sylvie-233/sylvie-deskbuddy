import path from 'node:path';
import type { DocumentParseResult } from '@deskbuddy/types';
import { checkAborted, getExtensionFromPath, resolveMaxChars, truncateText } from '../utils';
import type { DocumentParser, ParseOptions } from '../types';

/** 内置解析器产出的标准格式标识 */
export type BuiltinDocumentFormat = 'txt' | 'markdown' | 'csv' | 'docx' | 'xlsx' | 'pdf';

/** 内置解析器的中间输出：尚未应用 maxChars 截断与统一元数据填充 */
export interface BuiltParseOutput {
  format: BuiltinDocumentFormat;
  text: string;
  metadata?: Record<string, unknown>;
  /** 解析阶段自身是否已截断（如安全上限） */
  truncated?: boolean;
  /** 解析阶段截断前的完整字符数；未提供时取 output.text.length */
  originalCharCount?: number;
}

export type BuiltExtractor = (filePath: string, options?: ParseOptions) => Promise<BuiltParseOutput>;

/**
 * 将内置解析器的中间输出整理为 DocumentParseResult，并应用 maxChars 截断。
 */
export function finalizeBuiltOutput(
  filePath: string,
  output: BuiltParseOutput,
  options?: ParseOptions,
): DocumentParseResult {
  const resolvedPath = path.resolve(filePath);
  const extension = getExtensionFromPath(resolvedPath);
  const originalCharCount = output.originalCharCount ?? output.text.length;
  const limit = resolveMaxChars(options?.maxChars);
  const cut = output.text.length > limit;
  const text = cut ? truncateText(output.text, limit) : output.text;
  const metadata: Record<string, unknown> = {
    ...output.metadata,
    format: output.format,
    charCount: text.length,
    originalCharCount,
  };
  return {
    fileName: path.basename(resolvedPath),
    path: resolvedPath,
    extension,
    text,
    metadata,
    truncated: (output.truncated ?? false) || cut,
    unsupported: false,
  };
}

/**
 * 构建内置解析器：统一处理取消检查、maxChars 截断与结果字段填充。
 * 解析器本身抛出的 DocumentParseError 原样向上传递。
 */
export function defineBuiltinParser(extensions: readonly string[], extract: BuiltExtractor): DocumentParser {
  return {
    extensions,
    async parse(filePath, options) {
      checkAborted(options?.signal);
      const output = await extract(filePath, options);
      checkAborted(options?.signal);
      return finalizeBuiltOutput(filePath, output, options);
    },
  };
}
