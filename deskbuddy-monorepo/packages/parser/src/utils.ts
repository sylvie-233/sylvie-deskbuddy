import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_MAX_CHARS, MAX_EXTRACTED_CHARS } from './constants';
import { DocumentParseError } from './errors';

/**
 * 规范化扩展名：去空白、转小写、去掉前导点。
 * 例如 '.MD' -> 'md'，' TXT ' -> 'txt'。
 */
export function normalizeExtension(extension: string): string {
  return extension.trim().toLowerCase().replace(/^\.+/, '');
}

/** 从文件路径提取规范化扩展名（不含点、小写） */
export function getExtensionFromPath(filePath: string): string {
  return normalizeExtension(path.extname(filePath));
}

/** 解析 maxChars：缺失/NaN 回退默认上限；Infinity 视为不限制；负数按 0 处理 */
export function resolveMaxChars(maxChars: number | undefined): number {
  if (typeof maxChars !== 'number' || Number.isNaN(maxChars)) {
    return DEFAULT_MAX_CHARS;
  }
  if (maxChars === Number.POSITIVE_INFINITY) {
    return Number.MAX_SAFE_INTEGER;
  }
  if (maxChars <= 0) {
    return 0;
  }
  return Math.floor(maxChars);
}

/** 若取消信号已触发则抛出可识别的 CHAT_CANCELLED */
export function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DocumentParseError('CHAT_CANCELLED', '文档解析已取消');
  }
}

/** 去掉 UTF-8 BOM */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 截断文本到 maxChars 以内，避免切断 UTF-16 代理对（emoji 等）。
 * 返回值长度始终 <= maxChars，且不会留下孤立的高位代理。
 */
export function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end -= 1;
  }
  return text.slice(0, end);
}

export interface CappedText {
  text: string;
  truncated: boolean;
  /** 截断前的完整字符数 */
  originalCharCount: number;
}

/** 对提取结果施加安全上限（MAX_EXTRACTED_CHARS），记录截断前长度 */
export function capExtractedText(text: string): CappedText {
  if (text.length <= MAX_EXTRACTED_CHARS) {
    return { text, truncated: false, originalCharCount: text.length };
  }
  return {
    text: truncateText(text, MAX_EXTRACTED_CHARS),
    truncated: true,
    originalCharCount: text.length,
  };
}

/** 从任意异常中提取 Node 风格的错误码（如 ENOENT / EACCES） */
export function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/** 将文件系统异常归类为 DocumentParseError */
export function mapFileSystemError(error: unknown, action: string): DocumentParseError {
  if (error instanceof DocumentParseError) return error;
  const code = getNodeErrorCode(error);
  if (code === 'EACCES' || code === 'EPERM') {
    return new DocumentParseError('PERMISSION_DENIED', '没有权限访问该文件', { cause: error });
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new DocumentParseError('DOC_PARSE_FAILED', '文件不存在', { cause: error });
  }
  const detail = error instanceof Error && error.message.length > 0 ? `：${error.message}` : '';
  return new DocumentParseError('DOC_PARSE_FAILED', `${action}${detail}`, { cause: error });
}

/** 读取文件字节；读取前后检查取消信号，并归类文件系统错误 */
export async function readFileBytes(filePath: string, signal?: AbortSignal): Promise<Uint8Array> {
  checkAborted(signal);
  try {
    const buffer = await readFile(filePath);
    checkAborted(signal);
    return buffer;
  } catch (error) {
    if (error instanceof DocumentParseError) throw error;
    throw mapFileSystemError(error, '读取文件失败');
  }
}

/** 以 UTF-8 读取文本并去除 BOM */
export async function readTextFile(filePath: string, signal?: AbortSignal): Promise<string> {
  const bytes = await readFileBytes(filePath, signal);
  const decoded = new TextDecoder('utf-8').decode(bytes);
  return stripBom(decoded);
}

/** 将 UTF-8 字节解码为字符串（用于压缩包内的 XML 条目） */
export function decodeUtf8(bytes: Uint8Array): string {
  return stripBom(new TextDecoder('utf-8').decode(bytes));
}

/** 近似词数：CJK 字符逐字计数 + 其余按空白分隔且包含字母/数字的 token 计数 */
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
const WORD_TOKEN_RE = /[\p{L}\p{N}]/u;

export function countWords(text: string): number {
  if (text.length === 0) return 0;
  const cjkMatches = text.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const rest = text.replace(CJK_CHAR_RE, ' ');
  let tokenCount = 0;
  for (const token of rest.split(/\s+/)) {
    if (token.length > 0 && WORD_TOKEN_RE.test(token)) {
      tokenCount += 1;
    }
  }
  return cjkCount + tokenCount;
}

/** 行数（空文本为 0；换行符统一按 \r\n / \r / \n 切分） */
export function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

/** 解码 XML 实体：&amp; &lt; &gt; &quot; &apos; 以及十进制/十六进制数字实体 */
const XML_ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g;

function decodeNumericEntity(entity: string, radix: number, raw: string): string {
  const codePoint = Number.parseInt(entity, radix);
  if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return raw;
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return raw;
  return String.fromCodePoint(codePoint);
}

export function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(XML_ENTITY_RE, (raw, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          return decodeNumericEntity(entity.slice(2), 16, raw);
        }
        return decodeNumericEntity(entity.slice(1), 10, raw);
    }
  });
}

/** 解析 XML 标签中的属性（支持双引号与单引号，值会解码实体） */
const XML_ATTR_RE = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseXmlAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(XML_ATTR_RE)) {
    const name = match[1];
    if (name === undefined) continue;
    const rawValue = match[2] ?? match[3] ?? '';
    attrs[name] = decodeXmlEntities(rawValue);
  }
  return attrs;
}

/** 规范化 ZIP 内路径：统一斜杠、去掉前导 './' 与 '/'，并转小写便于匹配 */
export function normalizeZipPath(zipPath: string): string {
  let normalized = zipPath.replace(/\\/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  return normalized.toLowerCase();
}
