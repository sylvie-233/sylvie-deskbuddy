import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { DocumentParseResult } from '@deskbuddy/types';
import { MAX_FILE_BYTES, PPTX_UNSUPPORTED_MESSAGE, SUPPORTED_EXTENSIONS } from './constants';
import { DocumentParseError } from './errors';
import { csvParser } from './parsers/csvParser';
import { docxParser } from './parsers/docxParser';
import { markdownParser } from './parsers/markdownParser';
import { pdfParser } from './parsers/pdfParser';
import { txtParser } from './parsers/txtParser';
import { xlsxParser } from './parsers/xlsxParser';
import type { DocumentParser, ParseOptions } from './types';
import {
  checkAborted,
  getExtensionFromPath,
  getNodeErrorCode,
  mapFileSystemError,
  normalizeExtension,
  resolveMaxChars,
  truncateText,
} from './utils';

export type { ParseOptions, DocumentParser } from './types';
export type { DocumentParseResult } from '@deskbuddy/types';
export { DocumentParseError } from './errors';
export {
  DEFAULT_MAX_CHARS,
  MAX_FILE_BYTES,
  PPTX_RESERVED,
  PPTX_UNSUPPORTED_MESSAGE,
  SUPPORTED_EXTENSIONS,
} from './constants';

const BUILTIN_PARSERS: readonly DocumentParser[] = [
  txtParser,
  markdownParser,
  pdfParser,
  docxParser,
  xlsxParser,
  csvParser,
];

const BUILTIN_EXTENSION_SET: ReadonlySet<string> = new Set<string>(SUPPORTED_EXTENSIONS);

/** 扩展名（小写、不带点） -> 解析器 */
const parserRegistry = new Map<string, DocumentParser>();

/**
 * 注册自定义解析器（或覆盖内置扩展名的解析器）。
 * 扩展名比较忽略大小写与前导点；若没有任何有效扩展名则抛出 TypeError。
 */
export function registerParser(parser: DocumentParser): void {
  if (
    parser === null ||
    typeof parser !== 'object' ||
    typeof parser.parse !== 'function' ||
    !Array.isArray(parser.extensions)
  ) {
    throw new TypeError('registerParser 需要有效的 DocumentParser 实例');
  }
  let registered = false;
  for (const rawExtension of parser.extensions) {
    if (typeof rawExtension !== 'string') continue;
    const extension = normalizeExtension(rawExtension);
    if (extension.length === 0) continue;
    parserRegistry.set(extension, parser);
    registered = true;
  }
  if (!registered) {
    throw new TypeError('registerParser 需要至少一个有效的扩展名');
  }
}

for (const parser of BUILTIN_PARSERS) {
  registerParser(parser);
}

/**
 * 返回当前实际支持的扩展名列表（支持自定义注册的扩展名追加在后）。
 * pptx 属于 P2 预留，不在其中（见 PPTX_RESERVED）。
 */
export function getSupportedExtensions(): string[] {
  const builtins = SUPPORTED_EXTENSIONS.filter((extension) => parserRegistry.has(extension));
  const extras: string[] = [];
  for (const extension of parserRegistry.keys()) {
    if (!BUILTIN_EXTENSION_SET.has(extension)) extras.push(extension);
  }
  return [...builtins, ...extras];
}

/** 判断扩展名是否可解析：忽略大小写与前导点；pptx 默认返回 false */
export function isSupportedExtension(ext: string): boolean {
  const normalized = normalizeExtension(ext);
  return normalized.length > 0 && parserRegistry.has(normalized);
}

function normalizeParserFailure(error: unknown): DocumentParseError {
  if (error instanceof DocumentParseError) return error;
  const code = getNodeErrorCode(error);
  if (code === 'EACCES' || code === 'EPERM') {
    return new DocumentParseError('PERMISSION_DENIED', '没有权限访问该文件', { cause: error });
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new DocumentParseError('DOC_PARSE_FAILED', '文件不存在', { cause: error });
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new DocumentParseError('CHAT_CANCELLED', '文档解析已取消', { cause: error });
  }
  const detail = error instanceof Error && error.message.length > 0 ? `：${error.message}` : '';
  return new DocumentParseError('INTERNAL_ERROR', `文档解析发生内部错误${detail}`, { cause: error });
}

function normalizeParserResult(
  rawResult: DocumentParseResult,
  resolvedPath: string,
  extension: string,
  options?: ParseOptions,
): DocumentParseResult {
  const raw = (rawResult ?? {}) as Partial<DocumentParseResult>;
  const rawText = typeof raw.text === 'string' ? raw.text : '';
  const rawMetadata: Record<string, unknown> =
    typeof raw.metadata === 'object' && raw.metadata !== null ? raw.metadata : {};
  const parserTruncated = raw.truncated === true;
  const metaOriginal = rawMetadata.originalCharCount;
  const originalCharCount =
    parserTruncated &&
    typeof metaOriginal === 'number' &&
    Number.isFinite(metaOriginal) &&
    metaOriginal >= rawText.length
      ? Math.floor(metaOriginal)
      : rawText.length;

  const limit = resolveMaxChars(options?.maxChars);
  const cut = rawText.length > limit;
  const text = cut ? truncateText(rawText, limit) : rawText;
  const metadata: Record<string, unknown> = {
    ...rawMetadata,
    format:
      typeof rawMetadata.format === 'string' && rawMetadata.format.length > 0
        ? rawMetadata.format
        : extension,
    charCount: text.length,
    originalCharCount,
  };

  return {
    fileName: path.basename(resolvedPath),
    path: resolvedPath,
    extension,
    text,
    metadata,
    truncated: parserTruncated || cut,
    unsupported: raw.unsupported === true,
  };
}

/**
 * 解析文档的统一入口。
 *
 * 流程：取消检查 -> 解析绝对路径 -> stat 校验（存在/非目录/大小）-> 扩展名分发
 * -> 解析器提取 -> 取消检查 -> 统一 maxChars 截断与元数据填充。
 *
 * 所有失败都会抛出 DocumentParseError；不会向调用方泄漏未分类异常。
 */
export async function parseDocument(filePath: string, options?: ParseOptions): Promise<DocumentParseResult> {
  const signal = options?.signal;
  checkAborted(signal);

  const resolvedPath = path.resolve(filePath);
  let stats: Stats;
  try {
    stats = await stat(resolvedPath);
  } catch (error) {
    throw mapFileSystemError(error, '无法访问文件');
  }

  if (stats.isDirectory()) {
    throw new DocumentParseError('DOC_PARSE_FAILED', '目标路径是目录，无法解析为文档');
  }
  if (!stats.isFile()) {
    throw new DocumentParseError('DOC_PARSE_FAILED', '目标路径不是普通文件，无法解析');
  }

  const extension = getExtensionFromPath(resolvedPath);
  const parser = parserRegistry.get(extension);
  if (parser === undefined) {
    if (extension === 'pptx') {
      throw new DocumentParseError('DOC_UNSUPPORTED', PPTX_UNSUPPORTED_MESSAGE);
    }
    const message =
      extension.length > 0 ? `不支持的文档格式：.${extension}` : '不支持的文件类型：缺少扩展名';
    throw new DocumentParseError('DOC_UNSUPPORTED', message);
  }

  const maxMegabytes = Math.round(MAX_FILE_BYTES / (1024 * 1024));
  if (stats.size > MAX_FILE_BYTES) {
    throw new DocumentParseError('DOC_PARSE_FAILED', `文件过大（超过 ${maxMegabytes}MB 限制）`);
  }

  checkAborted(signal);
  let rawResult: DocumentParseResult;
  try {
    rawResult = await parser.parse(resolvedPath, options);
  } catch (error) {
    throw normalizeParserFailure(error);
  }
  checkAborted(signal);

  return normalizeParserResult(rawResult, resolvedPath, extension, options);
}
