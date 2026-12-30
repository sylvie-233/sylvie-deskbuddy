import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { expect } from 'vitest';
import { DocumentParseError } from '../src/errors';
import type { ErrorCode } from '@deskbuddy/types';

export interface ExpectedParseError {
  code: ErrorCode;
  message?: string | RegExp;
  retriable?: boolean;
}

/** 断言 Promise 以指定结构的 DocumentParseError 拒绝，并返回该错误对象 */
export async function expectParseError(
  promise: Promise<unknown>,
  expected: ExpectedParseError,
): Promise<DocumentParseError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(DocumentParseError);
  const parseError = caught as DocumentParseError;
  expect(parseError.name).toBe('DocumentParseError');
  expect(parseError.code).toBe(expected.code);
  if (expected.message !== undefined) {
    if (typeof expected.message === 'string') {
      expect(parseError.message).toContain(expected.message);
    } else {
      expect(parseError.message).toMatch(expected.message);
    }
  }
  if (expected.retriable !== undefined) {
    expect(parseError.retriable).toBe(expected.retriable);
  }
  return parseError;
}

/** 创建临时目录（测试用，调用方负责清理） */
export async function createTempDir(prefix = 'deskbuddy-parser-'): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

/** 删除临时目录 */
export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/** 在目录下写入文本文件并返回绝对路径 */
export async function writeTextFixture(dir: string, fileName: string, content: string): Promise<string> {
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, content, 'utf8');
  return filePath;
}

/** 在目录下写入二进制文件并返回绝对路径 */
export async function writeBytesFixture(dir: string, fileName: string, content: Uint8Array): Promise<string> {
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, content);
  return filePath;
}

/** 用 fflate 将 { 包内路径: 字符串或字节 } 打成 ZIP */
export function buildZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const zippable: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) {
    zippable[name] = typeof content === 'string' ? strToU8(content) : content;
  }
  return zipSync(zippable);
}

/** 构建最小 DOCX 字节（document.xml 必填，core.xml 可选） */
export function buildDocx(documentXml: string, coreXml?: string): Uint8Array {
  const files: Record<string, string> = {
    'word/document.xml': documentXml,
  };
  if (coreXml !== undefined) {
    files['docProps/core.xml'] = coreXml;
  }
  return buildZip(files);
}

export interface XlsxFixtureOptions {
  workbookXml: string;
  relsXml?: string;
  sharedStringsXml?: string;
  /** 工作表 XML，key 为包内路径（如 xl/worksheets/sheet1.xml） */
  sheets: Record<string, string>;
}

/** 构建最小 XLSX 字节 */
export function buildXlsx(options: XlsxFixtureOptions): Uint8Array {
  const files: Record<string, string> = {
    'xl/workbook.xml': options.workbookXml,
    ...options.sheets,
  };
  if (options.relsXml !== undefined) {
    files['xl/_rels/workbook.xml.rels'] = options.relsXml;
  }
  if (options.sharedStringsXml !== undefined) {
    files['xl/sharedStrings.xml'] = options.sharedStringsXml;
  }
  return buildZip(files);
}

export interface PdfFixtureOptions {
  /** 每页文本（ASCII） */
  pages?: string[];
  title?: string;
  /** 写入一个 Standard 加密字典，用于测试加密 PDF 的错误归类 */
  encrypted?: boolean;
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * 生成最小合法 PDF（正确的 xref 字节偏移），单页/多页文本可被 pdf.js 提取。
 * 仅用于测试，不引入第三方 PDF 生成库。
 */
export function buildPdf(options: PdfFixtureOptions = {}): Uint8Array {
  const pages = options.pages ?? ['Hello DeskBuddy'];
  const title = options.title;
  const pageCount = pages.length;

  const catalogObj = 1;
  const pagesObj = 2;
  const fontObj = 3;
  const firstPageObj = 4;
  const firstContentObj = firstPageObj + pageCount;
  const infoObj = firstContentObj + pageCount;
  const encryptObj = infoObj + 1;
  const maxObj = options.encrypted ? encryptObj : infoObj;

  const objects = new Map<number, string>();
  objects.set(catalogObj, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, index) => `${firstPageObj + index} 0 R`).join(' ');
  objects.set(pagesObj, `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`);
  objects.set(fontObj, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  pages.forEach((text, index) => {
    const pageObj = firstPageObj + index;
    const contentObj = firstContentObj + index;
    objects.set(
      pageObj,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj} 0 R >>`,
    );
    const stream = `BT /F1 24 Tf 72 720 Td (${escapePdfText(text)}) Tj ET`;
    objects.set(contentObj, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });

  objects.set(infoObj, title !== undefined ? `<< /Title (${escapePdfText(title)}) >>` : '<< >>');
  if (options.encrypted) {
    objects.set(
      encryptObj,
      '<< /Filter /Standard /V 1 /R 2 /O <0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF> /U <0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF> /P -4 >>',
    );
  }

  let output = '%PDF-1.4\n';
  const offsets = new Array<number>(maxObj + 1).fill(0);
  for (let objNum = 1; objNum <= maxObj; objNum += 1) {
    offsets[objNum] = output.length;
    output += `${objNum} 0 obj\n${objects.get(objNum) ?? '<< >>'}\nendobj\n`;
  }

  const xrefOffset = output.length;
  output += `xref\n0 ${maxObj + 1}\n0000000000 65535 f \n`;
  for (let objNum = 1; objNum <= maxObj; objNum += 1) {
    output += `${String(offsets[objNum] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  const encryptPart = options.encrypted
    ? ` /Encrypt ${encryptObj} 0 R /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>]`
    : '';
  output += `trailer\n<< /Size ${maxObj + 1} /Root 1 0 R /Info ${infoObj} 0 R${encryptPart} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return strToU8(output);
}
