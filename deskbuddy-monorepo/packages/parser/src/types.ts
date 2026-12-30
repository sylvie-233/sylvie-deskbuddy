import type { DocumentParseResult } from '@deskbuddy/types';

/** 解析选项 */
export interface ParseOptions {
  /** 返回文本的最大字符数；默认 20000（对齐技术规范单请求正文上限） */
  maxChars?: number;
  /** 取消信号：解析前、读取文件后与解析完成后都会检查 */
  signal?: AbortSignal;
}

/** 文档解析器抽象：每种格式一个解析器，统一返回 DocumentParseResult */
export interface DocumentParser {
  /** 该解析器负责的扩展名（小写、不带点；比较时忽略大小写与前导点） */
  readonly extensions: readonly string[];
  /**
   * 解析指定文件。
   * 失败时应抛出 DocumentParseError；底层文件读取失败也应被归类为 DocumentParseError。
   */
  parse(filePath: string, options?: ParseOptions): Promise<DocumentParseResult>;
}
