import { countLines, countWords, readTextFile } from '../utils';
import { defineBuiltinParser } from './builtinParser';
import type { DocumentParser } from '../types';

/**
 * Markdown 解析器：按纯文本读取并保留正文原样（含 front-matter 与 Markdown 标记），
 * 供后续摘要模型理解文档结构。
 */
export const markdownParser: DocumentParser = defineBuiltinParser(['md', 'markdown'], async (filePath, options) => {
  const text = await readTextFile(filePath, options?.signal);
  return {
    format: 'markdown',
    text,
    metadata: {
      encoding: 'utf-8',
      lineCount: countLines(text),
      wordCount: countWords(text),
    },
  };
});
