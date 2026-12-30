import { DocumentParseError } from '../errors';
import { capExtractedText, countWords, decodeUtf8, decodeXmlEntities, readFileBytes } from '../utils';
import { unzipSelectedEntries } from '../zipUtils';
import { defineBuiltinParser } from './builtinParser';
import type { BuiltParseOutput } from './builtinParser';
import type { DocumentParser } from '../types';

const DOCX_DOCUMENT_PATH = 'word/document.xml';
const DOCX_CORE_PATH = 'docprops/core.xml';

/**
 * 文档 XML 词法扫描：
 * - <w:t>...</w:t> 文本节点（转义实体）
 * - <w:tab/> 制表符、<w:br/> / <w:cr/> 换行
 * - <w:p/> 空段落、</w:p> / </w:tc> / </w:tr> 结构边界
 */
const DOCX_TOKEN_RE =
  /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:br(?:\s[^>]*)?\/>|<w:cr(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?\/>|<\/(w:p|w:tc|w:tr)\s*>/gi;

const DOCX_PARAGRAPH_RE = /<w:p(?:\s[^>]*)?\/?>/gi;
const DOCX_TITLE_RE = /<dc:title(?:\s[^>]*)?>([\s\S]*?)<\/dc:title>/i;

/** 从 document.xml 提取纯文本（表格单元格间以制表符分隔，行以换行分隔） */
export function extractDocxText(documentXml: string): { text: string; paragraphCount: number } {
  // 去掉 XML 注释，避免注释里的占位标签被当作正文
  const sanitizedXml = documentXml.replace(/<!--[\s\S]*?-->/g, '');
  const chunks: string[] = [];
  for (const match of sanitizedXml.matchAll(DOCX_TOKEN_RE)) {
    const token = match[0];
    const textContent = match[1];
    const closingTag = match[2]?.toLowerCase();
    if (textContent !== undefined) {
      chunks.push(decodeXmlEntities(textContent));
      continue;
    }
    if (closingTag === 'w:p') {
      chunks.push('\n');
      continue;
    }
    if (closingTag === 'w:tc') {
      // 单元格内最后一段的换行改为单元格分隔符
      if (chunks[chunks.length - 1] === '\n') chunks.pop();
      chunks.push('\t');
      continue;
    }
    if (closingTag === 'w:tr') {
      const last = chunks[chunks.length - 1];
      if (last === '\t' || last === '\n') chunks.pop();
      chunks.push('\n');
      continue;
    }
    const lowerToken = token.toLowerCase();
    if (lowerToken.startsWith('<w:tab')) {
      chunks.push('\t');
    } else {
      // <w:br/>、<w:cr/>、自闭合的 <w:p/>
      chunks.push('\n');
    }
  }

  const text = chunks
    .join('')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const paragraphMatches = sanitizedXml.match(DOCX_PARAGRAPH_RE);
  return {
    text,
    paragraphCount: paragraphMatches ? paragraphMatches.length : 0,
  };
}

/** 从 docProps/core.xml 提取标题；不存在或为空时返回 undefined */
export function extractDocxTitle(coreXml: string | undefined): string | undefined {
  if (coreXml === undefined) return undefined;
  const match = DOCX_TITLE_RE.exec(coreXml);
  if (!match) return undefined;
  const raw = decodeXmlEntities(match[1] ?? '').trim();
  return raw.length > 0 ? raw : undefined;
}

/** 纯函数：从解压后的条目构建解析输出（便于单测） */
export function parseDocxEntries(entries: ReadonlyMap<string, Uint8Array>): BuiltParseOutput {
  const documentBytes = entries.get(DOCX_DOCUMENT_PATH);
  if (documentBytes === undefined) {
    throw new DocumentParseError('DOC_PARSE_FAILED', 'DOCX 解析失败：缺少主文档内容（word/document.xml）');
  }
  const documentXml = decodeUtf8(documentBytes);
  const { text: fullText, paragraphCount } = extractDocxText(documentXml);
  if (fullText.length === 0) {
    throw new DocumentParseError('DOC_PARSE_FAILED', 'DOCX 未提取到文本内容（文档正文为空）');
  }

  const coreBytes = entries.get(DOCX_CORE_PATH);
  const coreXml = coreBytes === undefined ? undefined : decodeUtf8(coreBytes);
  const title = extractDocxTitle(coreXml);

  const capped = capExtractedText(fullText);
  const metadata: Record<string, unknown> = {
    paragraphCount,
    wordCount: countWords(capped.text),
  };
  if (title !== undefined) metadata.title = title;

  return {
    format: 'docx',
    text: capped.text,
    metadata,
    truncated: capped.truncated,
    originalCharCount: capped.originalCharCount,
  };
}

/** DOCX 解析器：基于 fflate 解压 word/document.xml 并提取段落与表格文本 */
export const docxParser: DocumentParser = defineBuiltinParser(['docx'], async (filePath, options) => {
  const bytes = await readFileBytes(filePath, options?.signal);
  const entries = unzipSelectedEntries(
    bytes,
    (entryPath) => entryPath === DOCX_DOCUMENT_PATH || entryPath === DOCX_CORE_PATH,
    'DOCX 解析失败：文件格式损坏或不是有效的 DOCX',
  );
  return parseDocxEntries(entries);
});
