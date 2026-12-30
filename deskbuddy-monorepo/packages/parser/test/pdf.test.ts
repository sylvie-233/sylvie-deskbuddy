import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from '../src/index';
import { normalizePdfText } from '../src/parsers/pdfParser';
import { buildPdf, createTempDir, expectParseError, removeTempDir, writeBytesFixture } from './helpers';

describe('PDF 解析', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await createTempDir();
  });

  afterAll(async () => {
    await removeTempDir(tempDir);
  });

  it('提取最小 PDF 的文本、页数与标题', async () => {
    const bytes = buildPdf({ pages: ['Hello DeskBuddy'], title: 'DeskBuddy Test PDF' });
    const filePath = await writeBytesFixture(tempDir, 'hello.pdf', bytes);
    const result = await parseDocument(filePath);

    expect(result.fileName).toBe('hello.pdf');
    expect(result.path).toBe(filePath);
    expect(result.extension).toBe('pdf');
    expect(result.unsupported).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe('Hello DeskBuddy');
    expect(result.metadata.format).toBe('pdf');
    expect(result.metadata.pageCount).toBe(1);
    expect(result.metadata.title).toBe('DeskBuddy Test PDF');
    expect(result.metadata.charCount).toBe('Hello DeskBuddy'.length);
    expect(result.metadata.originalCharCount).toBe('Hello DeskBuddy'.length);
  });

  it('多页 PDF 合并文本并返回正确页数', async () => {
    const bytes = buildPdf({ pages: ['Page One', 'Page Two'] });
    const filePath = await writeBytesFixture(tempDir, 'multi.pdf', bytes);
    const result = await parseDocument(filePath);

    expect(result.metadata.pageCount).toBe(2);
    expect(result.metadata.title).toBeUndefined();
    expect(result.text).toContain('Page One');
    expect(result.text).toContain('Page Two');
  });

  it('按 maxChars 截断 PDF 文本并保留截断前长度', async () => {
    const bytes = buildPdf({ pages: ['Hello DeskBuddy'] });
    const filePath = await writeBytesFixture(tempDir, 'short.pdf', bytes);
    const result = await parseDocument(filePath, { maxChars: 5 });

    expect(result.text).toBe('Hello');
    expect(result.truncated).toBe(true);
    expect(result.metadata.charCount).toBe(5);
    expect(result.metadata.originalCharCount).toBe('Hello DeskBuddy'.length);
    expect(result.metadata.pageCount).toBe(1);
  });

  it('空白页（无文本层）抛出 DOC_PARSE_FAILED 并提示扫描件', async () => {
    const bytes = buildPdf({ pages: [''] });
    const filePath = await writeBytesFixture(tempDir, 'blank.pdf', bytes);
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: 'PDF 未提取到文本（可能是扫描件，暂不支持 OCR）',
    });
  });

  it('无效 PDF 字节归类为 DOC_PARSE_FAILED，不抛出原始异常', async () => {
    const filePath = await writeBytesFixture(tempDir, 'invalid.pdf', new TextEncoder().encode('this is not a pdf'));
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: /^PDF 解析失败/,
    });
  });

  it('损坏的 PDF（仅有文件头）归类为 DOC_PARSE_FAILED', async () => {
    const filePath = await writeBytesFixture(
      tempDir,
      'corrupt.pdf',
      new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\n'),
    );
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: /^PDF 解析失败/,
    });
  });

  it('加密 PDF 归类为 DOC_PARSE_FAILED', async () => {
    const bytes = buildPdf({ pages: ['Secret'], encrypted: true });
    const filePath = await writeBytesFixture(tempDir, 'encrypted.pdf', bytes);
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: /^PDF 解析失败/,
    });
  });

  it('空 PDF 文件抛出 DOC_PARSE_FAILED', async () => {
    const filePath = await writeBytesFixture(tempDir, 'empty.pdf', new Uint8Array(0));
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_PARSE_FAILED',
      message: '文件为空',
    });
  });

  it('大写 .PDF 扩展名同样可解析', async () => {
    const bytes = buildPdf({ pages: ['Upper PDF'] });
    const filePath = await writeBytesFixture(tempDir, 'UPPER.PDF', bytes);
    const result = await parseDocument(filePath);
    expect(result.extension).toBe('pdf');
    expect(result.text).toBe('Upper PDF');
  });

  it('normalizePdfText 处理 CRLF、分页符与多余空行', () => {
    expect(normalizePdfText('Page1\r\n\r\n\r\n\fPage2  \n')).toBe('Page1\n\nPage2');
  });
});
