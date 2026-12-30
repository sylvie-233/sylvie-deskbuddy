import { MAX_EXCEL_COLUMNS } from '../constants';
import { DocumentParseError } from '../errors';
import {
  capExtractedText,
  decodeUtf8,
  decodeXmlEntities,
  parseXmlAttributes,
  readFileBytes,
} from '../utils';
import { unzipSelectedEntries } from '../zipUtils';
import { defineBuiltinParser } from './builtinParser';
import type { BuiltParseOutput } from './builtinParser';
import type { DocumentParser } from '../types';

const WORKBOOK_PATH = 'xl/workbook.xml';
const WORKBOOK_RELS_PATH = 'xl/_rels/workbook.xml.rels';
const SHARED_STRINGS_PATH = 'xl/sharedstrings.xml';

export interface WorkbookSheetRef {
  name: string;
  relId?: string;
}

export interface ParsedSheet {
  name: string;
  rows: string[][];
}

/** 大小写不敏感地读取 XML 属性 */
function getAttribute(attrs: Record<string, string>, name: string): string | undefined {
  const direct = attrs[name];
  if (direct !== undefined) return direct;
  const lowerName = name.toLowerCase();
  for (const [key, value] of Object.entries(attrs)) {
    if (key.toLowerCase() === lowerName) return value;
  }
  return undefined;
}

/** 拼接一段 XML 中所有 <t> 文本节点并解码实体 */
function collectTextNodes(xml: string): string {
  let text = '';
  for (const match of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi)) {
    text += decodeXmlEntities(match[1] ?? '');
  }
  return text;
}

/** 解析 xl/sharedStrings.xml：每个 <si> 拼接其全部 <t>（支持富文本 run） */
export function parseSharedStrings(xml: string): string[] {
  const result: string[] = [];
  for (const match of xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/gi)) {
    const inner = (match[1] ?? '').replace(/<rPh(?:\s[^>]*)?>[\s\S]*?<\/rPh>/gi, '');
    result.push(collectTextNodes(inner));
  }
  return result;
}

/** 单元格引用（如 "AB12"）转 0 基列索引；非法引用返回 null */
export function columnIndexFromRef(ref: string): number | null {
  const match = /^([A-Za-z]+)\d+$/.exec(ref.trim());
  if (!match) return null;
  const letters = match[1];
  if (letters === undefined || letters.length === 0) return null;
  let index = 0;
  for (const ch of letters.toUpperCase()) {
    index = index * 26 + (ch.charCodeAt(0) - 64);
    if (index > MAX_EXCEL_COLUMNS) return null;
  }
  return index - 1;
}

/** 提取单个 <c> 单元格的值 */
function extractCellValue(innerXml: string, cellType: string | undefined, sharedStrings: readonly string[]): string {
  const normalizedType = cellType?.trim().toLowerCase();
  if (normalizedType === 'inlinestr' || (normalizedType === undefined && /<is(?:\s|>)/i.test(innerXml))) {
    const isMatch = /<is(?:\s[^>]*)?>([\s\S]*?)<\/is>/i.exec(innerXml);
    const scope = isMatch ? (isMatch[1] ?? '') : innerXml;
    return collectTextNodes(scope);
  }

  const valueMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/i.exec(innerXml);
  const rawValue = valueMatch ? decodeXmlEntities(valueMatch[1] ?? '') : '';

  if (normalizedType === 's') {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) return '';
    const index = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(index) || index < 0 || index >= sharedStrings.length) return '';
    return sharedStrings[index] ?? '';
  }
  if (normalizedType === 'b') {
    const normalized = rawValue.trim().toLowerCase();
    if (normalized === '1' || normalized === 'true') return 'TRUE';
    if (normalized === '0' || normalized === 'false') return 'FALSE';
    return rawValue.trim();
  }
  if (normalizedType === 'str' || normalizedType === 'e' || normalizedType === 'd') {
    return rawValue;
  }
  // 默认数值（t="n" 或缺省）
  return rawValue.trim();
}

/** 解析工作表 XML 为二维数组：按单元格引用列字母补齐空列，裁剪尾部空列，跳过空行 */
export function parseWorksheetRows(xml: string, sharedStrings: readonly string[]): string[][] {
  const rows: string[][] = [];
  for (const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/gi)) {
    const inner = rowMatch[2] ?? '';
    if (inner.length === 0) continue;

    const cells: string[] = [];
    let nextColumn = 0;
    for (const cellMatch of inner.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)) {
      const cellAttrs = parseXmlAttributes(cellMatch[1] ?? '');
      const cellInner = cellMatch[2] ?? '';
      const ref = getAttribute(cellAttrs, 'r');
      let columnIndex = nextColumn;
      if (ref !== undefined) {
        const parsed = columnIndexFromRef(ref);
        if (parsed !== null) columnIndex = parsed;
      }
      const value = extractCellValue(cellInner, getAttribute(cellAttrs, 't'), sharedStrings);
      while (cells.length < columnIndex) cells.push('');
      cells[columnIndex] = value;
      nextColumn = columnIndex + 1;
    }

    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

/** 解析 xl/workbook.xml 中的工作表列表（保持工作簿顺序） */
export function parseWorkbookSheets(xml: string): WorkbookSheetRef[] {
  const sheets: WorkbookSheetRef[] = [];
  for (const match of xml.matchAll(/<sheet\b([^>]*?)\/?>/gi)) {
    const attrs = parseXmlAttributes(match[1] ?? '');
    const name = getAttribute(attrs, 'name');
    if (name === undefined) continue;
    let relId = getAttribute(attrs, 'r:id') ?? getAttribute(attrs, 'id');
    if (relId === undefined) {
      for (const [key, value] of Object.entries(attrs)) {
        if (key.toLowerCase().endsWith(':id')) {
          relId = value;
          break;
        }
      }
    }
    const ref: WorkbookSheetRef = { name };
    if (relId !== undefined && relId.length > 0) ref.relId = relId;
    sheets.push(ref);
  }
  return sheets;
}

/** 解析 xl/_rels/workbook.xml.rels：关系 Id（小写） -> Target */
export function parseWorkbookRels(xml: string): Map<string, string> {
  const rels = new Map<string, string>();
  for (const match of xml.matchAll(/<Relationship\b([^>]*?)\/?>/gi)) {
    const attrs = parseXmlAttributes(match[1] ?? '');
    const id = getAttribute(attrs, 'Id');
    const target = getAttribute(attrs, 'Target');
    if (id !== undefined && target !== undefined && id.length > 0 && target.length > 0) {
      rels.set(id.toLowerCase(), target);
    }
  }
  return rels;
}

/** 将关系 Target 解析为包内规范化路径（相对 xl/ 目录或绝对路径） */
export function resolveSheetTarget(target: string): string {
  const cleaned = target.replace(/\\/g, '/').trim();
  if (cleaned.length === 0) return '';
  let combined: string;
  if (cleaned.startsWith('/')) {
    combined = cleaned;
  } else if (cleaned.toLowerCase().startsWith('xl/')) {
    combined = cleaned;
  } else {
    combined = `xl/${cleaned}`;
  }
  const parts: string[] = [];
  for (const segment of combined.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join('/').toLowerCase();
}

function normalizeTabularCell(value: string): string {
  return value.replace(/\r\n|\r|\n/g, ' ').replace(/\t/g, ' ');
}

/** 纯函数：从解压后的条目构建解析输出（便于单测） */
export function parseXlsxEntries(entries: ReadonlyMap<string, Uint8Array>): BuiltParseOutput {
  const workbookBytes = entries.get(WORKBOOK_PATH);
  if (workbookBytes === undefined) {
    throw new DocumentParseError('DOC_PARSE_FAILED', 'XLSX 解析失败：缺少工作簿定义（xl/workbook.xml）');
  }
  const sheetRefs = parseWorkbookSheets(decodeUtf8(workbookBytes));
  if (sheetRefs.length === 0) {
    throw new DocumentParseError('DOC_PARSE_FAILED', 'XLSX 解析失败：工作簿中未找到工作表');
  }

  const relsBytes = entries.get(WORKBOOK_RELS_PATH);
  const rels = relsBytes === undefined ? new Map<string, string>() : parseWorkbookRels(decodeUtf8(relsBytes));
  const sharedBytes = entries.get(SHARED_STRINGS_PATH);
  const sharedStrings = sharedBytes === undefined ? [] : parseSharedStrings(decodeUtf8(sharedBytes));

  const parsedSheets: ParsedSheet[] = [];
  for (let index = 0; index < sheetRefs.length; index += 1) {
    const sheetRef = sheetRefs[index];
    if (sheetRef === undefined) continue;
    const relTarget = sheetRef.relId === undefined ? undefined : rels.get(sheetRef.relId.toLowerCase());
    const resolvedPath = relTarget === undefined ? '' : resolveSheetTarget(relTarget);
    let sheetBytes = resolvedPath.length > 0 ? entries.get(resolvedPath) : undefined;
    if (sheetBytes === undefined) {
      // 关系缺失或路径异常时回退到按序号命名的工作表
      sheetBytes = entries.get(`xl/worksheets/sheet${index + 1}.xml`);
    }
    if (sheetBytes === undefined) continue;
    parsedSheets.push({
      name: sheetRef.name,
      rows: parseWorksheetRows(decodeUtf8(sheetBytes), sharedStrings),
    });
  }

  if (parsedSheets.length === 0) {
    throw new DocumentParseError('DOC_PARSE_FAILED', 'XLSX 解析失败：未找到工作表内容');
  }

  const sheetTexts: string[] = [];
  const sheetMeta: { name: string; rowCount: number; columnCount: number }[] = [];
  for (const sheet of parsedSheets) {
    let columnCount = 0;
    for (const row of sheet.rows) {
      if (row.length > columnCount) columnCount = row.length;
    }
    const displayName = sheet.name.replace(/[\r\n]+/g, ' ');
    const lines: string[] = [`# Sheet: ${displayName}`];
    for (const row of sheet.rows) {
      const cells: string[] = [];
      for (let column = 0; column < columnCount; column += 1) {
        cells.push(normalizeTabularCell(row[column] ?? ''));
      }
      lines.push(cells.join('\t').replace(/\t+$/, ''));
    }
    sheetTexts.push(lines.join('\n'));
    sheetMeta.push({ name: sheet.name, rowCount: sheet.rows.length, columnCount });
  }

  const fullText = sheetTexts.join('\n\n');
  const capped = capExtractedText(fullText);
  return {
    format: 'xlsx',
    text: capped.text,
    metadata: {
      sheetCount: sheetMeta.length,
      sheets: sheetMeta,
    },
    truncated: capped.truncated,
    originalCharCount: capped.originalCharCount,
  };
}

/** XLSX 解析器：fflate 解压 workbook/rels/sharedStrings/worksheets 并提取为按工作表分段的 TSV 文本 */
export const xlsxParser: DocumentParser = defineBuiltinParser(['xlsx'], async (filePath, options) => {
  const bytes = await readFileBytes(filePath, options?.signal);
  const entries = unzipSelectedEntries(
    bytes,
    (entryPath) =>
      entryPath === WORKBOOK_PATH ||
      entryPath === WORKBOOK_RELS_PATH ||
      entryPath === SHARED_STRINGS_PATH ||
      /^xl\/worksheets\/[^/]+\.xml$/.test(entryPath),
    'XLSX 解析失败：文件格式损坏或不是有效的 XLSX',
  );
  return parseXlsxEntries(entries);
});
