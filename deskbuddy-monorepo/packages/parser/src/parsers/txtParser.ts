import { countLines, countWords, readTextFile } from '../utils';
import { defineBuiltinParser } from './builtinParser';
import type { DocumentParser } from '../types';

/** 纯文本解析器：UTF-8 读取、去 BOM、保留原始内容 */
export const txtParser: DocumentParser = defineBuiltinParser(['txt'], async (filePath, options) => {
  const text = await readTextFile(filePath, options?.signal);
  return {
    format: 'txt',
    text,
    metadata: {
      encoding: 'utf-8',
      lineCount: countLines(text),
      wordCount: countWords(text),
    },
  };
});
