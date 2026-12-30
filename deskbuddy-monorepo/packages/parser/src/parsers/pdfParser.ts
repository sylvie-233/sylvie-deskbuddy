import { DocumentParseError } from '../errors';
import { capExtractedText, checkAborted, readFileBytes } from '../utils';
import { defineBuiltinParser } from './builtinParser';
import type { DocumentParser } from '../types';

const PDF_PARSE_FAILED_MESSAGE = 'PDF 解析失败：文件损坏、已加密或格式不受支持';
const PDF_NO_TEXT_MESSAGE = 'PDF 未提取到文本（可能是扫描件，暂不支持 OCR）';

/** 规范化 PDF 提取文本：统一换行、分页符（换页符）转为空行、压缩多余空行 */
export function normalizePdfText(rawText: string): string {
  return rawText
    .replace(/\r\n?/g, '\n')
    .replace(/\f/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * PDF 解析器：动态加载 unpdf（内部使用 pdf.js），提取合并后的纯文本与页数/标题。
 * 扫描件（无文本层）与加密/损坏文件均归类为 DOC_PARSE_FAILED，不向上抛出原始异常。
 */
export const pdfParser: DocumentParser = defineBuiltinParser(['pdf'], async (filePath, options) => {
  const bytes = await readFileBytes(filePath, options?.signal);
  if (bytes.length === 0) {
    throw new DocumentParseError('DOC_PARSE_FAILED', 'PDF 解析失败：文件为空');
  }

  try {
    // 动态导入：仅在解析 PDF 时承担 pdf.js 的加载成本
    const { getDocumentProxy, extractText, getMeta } = await import('unpdf');
    checkAborted(options?.signal);

    const doc = await getDocumentProxy(bytes);
    try {
      const pageCount = typeof doc.numPages === 'number' ? doc.numPages : 0;
      const extracted = await extractText(doc, { mergePages: true });
      checkAborted(options?.signal);

      let title: string | undefined;
      try {
        const meta = await getMeta(doc);
        const rawTitle = meta.info.Title;
        if (typeof rawTitle === 'string') {
          const trimmed = rawTitle.trim();
          if (trimmed.length > 0) title = trimmed;
        }
      } catch {
        // 元信息读取失败不影响正文提取
      }

      const rawText = typeof extracted.text === 'string' ? extracted.text : '';
      const normalizedText = normalizePdfText(rawText);
      if (normalizedText.length === 0) {
        throw new DocumentParseError('DOC_PARSE_FAILED', PDF_NO_TEXT_MESSAGE);
      }

      const totalPages = extracted.totalPages > 0 ? extracted.totalPages : pageCount;
      const capped = capExtractedText(normalizedText);
      const metadata: Record<string, unknown> = { pageCount: totalPages };
      if (title !== undefined) metadata.title = title;

      return {
        format: 'pdf',
        text: capped.text,
        metadata,
        truncated: capped.truncated,
        originalCharCount: capped.originalCharCount,
      };
    } finally {
      try {
        await doc.loadingTask.destroy();
      } catch {
        // 释放文档资源失败不影响解析结果
      }
    }
  } catch (error) {
    if (error instanceof DocumentParseError) throw error;
    throw new DocumentParseError('DOC_PARSE_FAILED', PDF_PARSE_FAILED_MESSAGE, { cause: error });
  }
});
