import { readTextFile } from '../utils';
import { defineBuiltinParser } from './builtinParser';
import type { BuiltParseOutput } from './builtinParser';
import type { DocumentParser } from '../types';

/**
 * 解析 CSV 文本为二维数组。
 * 支持 RFC 4180 风格：双引号包裹字段、"" 转义引号、引号内的逗号/制表符/换行、CRLF/CR/LF 行结束。
 * 会跳过完全空白的行（含末尾换行产生的空行）；未闭合的引号按容错方式保留剩余内容。
 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let fieldStarted = false;
  let inQuotes = false;
  let index = 0;
  const length = text.length;

  const pushField = (): void => {
    row.push(field);
    field = '';
    fieldStarted = false;
  };
  const pushRow = (): void => {
    pushField();
    if (row.some((cell) => cell !== '')) {
      rows.push(row);
    }
    row = [];
  };

  while (index < length) {
    const ch = text.charAt(index);
    if (inQuotes) {
      if (ch === '"') {
        if (text.charAt(index + 1) === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      field += ch;
      index += 1;
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      index += 1;
      continue;
    }
    if (ch === ',') {
      pushField();
      index += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      index += ch === '\r' && text.charAt(index + 1) === '\n' ? 2 : 1;
      pushRow();
      continue;
    }
    field += ch;
    fieldStarted = true;
    index += 1;
  }

  if (fieldStarted || field.length > 0 || row.length > 0) {
    pushRow();
  }
  return rows;
}

/** 将单元格规范为单行可读形式（表内换行与制表符替换为空格，避免破坏 TSV 行结构） */
function normalizeTabularCell(value: string): string {
  return value.replace(/\r\n|\r|\n/g, ' ').replace(/\t/g, ' ');
}

function formatRow(cells: readonly string[], columnCount: number): string {
  const padded: string[] = [];
  for (let i = 0; i < columnCount; i += 1) {
    padded.push(normalizeTabularCell(cells[i] ?? ''));
  }
  return padded.join('\t').replace(/\t+$/, '');
}

/** 纯函数：把已去 BOM 的 CSV 文本转为解析输出（便于单测） */
export function parseCsvContent(rawText: string): BuiltParseOutput {
  const rows = parseCsvRows(rawText);
  if (rows.length === 0) {
    return {
      format: 'csv',
      text: '',
      metadata: {
        encoding: 'utf-8',
        rowCount: 0,
        columnCount: 0,
        headers: [],
      },
    };
  }

  const headerRow = rows[0] ?? [];
  const dataRows = rows.slice(1);
  const headers = headerRow.map((cell) => cell.trim());
  let columnCount = 0;
  for (const row of rows) {
    if (row.length > columnCount) columnCount = row.length;
  }

  const lines: string[] = [formatRow(headers, columnCount)];
  for (const row of dataRows) {
    lines.push(formatRow(row, columnCount));
  }

  return {
    format: 'csv',
    text: lines.join('\n'),
    metadata: {
      encoding: 'utf-8',
      rowCount: dataRows.length,
      columnCount,
      headers,
    },
  };
}

/** CSV 解析器：首行为表头，输出表头 + 数据行的制表符分隔文本 */
export const csvParser: DocumentParser = defineBuiltinParser(['csv'], async (filePath, options) => {
  const rawText = await readTextFile(filePath, options?.signal);
  return parseCsvContent(rawText);
});
