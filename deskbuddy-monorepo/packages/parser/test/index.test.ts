import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_CHARS,
  DocumentParseError,
  MAX_FILE_BYTES,
  PPTX_RESERVED,
  PPTX_UNSUPPORTED_MESSAGE,
  getSupportedExtensions,
  isSupportedExtension,
  parseDocument,
} from '../src/index';
import {
  createTempDir,
  expectParseError,
  removeTempDir,
  writeBytesFixture,
  writeTextFixture,
} from './helpers';

describe('@deskbuddy/parser 公共抽象', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await createTempDir();
  });

  afterAll(async () => {
    await removeTempDir(tempDir);
  });

  it('导出支持的扩展名：P0+P1，pptx 单独预留', () => {
    expect(getSupportedExtensions()).toEqual(['txt', 'md', 'markdown', 'pdf', 'docx', 'xlsx', 'csv']);
    expect(getSupportedExtensions()).not.toContain('pptx');
    expect(PPTX_RESERVED).toEqual(['pptx']);
    expect(DEFAULT_MAX_CHARS).toBe(20000);
  });

  it('isSupportedExtension 忽略大小写与前导点，pptx 返回 false', () => {
    expect(isSupportedExtension('txt')).toBe(true);
    expect(isSupportedExtension('TXT')).toBe(true);
    expect(isSupportedExtension('.Txt')).toBe(true);
    expect(isSupportedExtension(' .md ')).toBe(true);
    expect(isSupportedExtension('markdown')).toBe(true);
    expect(isSupportedExtension('.PDF')).toBe(true);
    expect(isSupportedExtension('DOCX')).toBe(true);
    expect(isSupportedExtension('.XLSX')).toBe(true);
    expect(isSupportedExtension('csv')).toBe(true);
    expect(isSupportedExtension('pptx')).toBe(false);
    expect(isSupportedExtension('.PPTX')).toBe(false);
    expect(isSupportedExtension('doc')).toBe(false);
    expect(isSupportedExtension('')).toBe(false);
    expect(isSupportedExtension('.')).toBe(false);
  });

  it('DocumentParseError 记录 code / retriable 并继承 Error', () => {
    const unsupported = new DocumentParseError('DOC_UNSUPPORTED', '不支持');
    expect(unsupported).toBeInstanceOf(Error);
    expect(unsupported).toBeInstanceOf(DocumentParseError);
    expect(unsupported.name).toBe('DocumentParseError');
    expect(unsupported.code).toBe('DOC_UNSUPPORTED');
    expect(unsupported.retriable).toBe(false);

    const failed = new DocumentParseError('DOC_PARSE_FAILED', '解析失败');
    expect(failed.code).toBe('DOC_PARSE_FAILED');
    expect(failed.retriable).toBe(true);

    const denied = new DocumentParseError('PERMISSION_DENIED', '无权限');
    expect(denied.retriable).toBe(false);

    const overridden = new DocumentParseError('DOC_PARSE_FAILED', '解析失败', {
      retriable: false,
      cause: new Error('root'),
    });
    expect(overridden.retriable).toBe(false);
    expect(overridden.cause).toBeInstanceOf(Error);
  });

  it('解析 txt：去 BOM、保留正文、补齐路径与元数据', async () => {
    const content = '\uFEFF第一行 Hello,\n第二行 world!\n';
    const filePath = await writeTextFixture(tempDir, 'hello.txt', content);
    const result = await parseDocument(filePath);

    expect(result.fileName).toBe('hello.txt');
    expect(result.path).toBe(path.resolve(filePath));
    expect(result.extension).toBe('txt');
    expect(result.unsupported).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe('第一行 Hello,\n第二行 world!\n');
    expect(result.text.startsWith('\uFEFF')).toBe(false);
    expect(result.metadata.format).toBe('txt');
    expect(result.metadata.charCount).toBe(result.text.length);
    expect(result.metadata.originalCharCount).toBe(result.text.length);
    expect(result.metadata.lineCount).toBe(3);
    expect(result.metadata.wordCount).toBe(8);
  });

  it('解析 markdown：保留原文（含 front-matter），格式标记为 markdown', async () => {
    const content = '---\ntitle: 笔记\n---\n# 标题\n\nHello world\n';
    const filePath = await writeTextFixture(tempDir, 'notes.md', content);
    const result = await parseDocument(filePath);

    expect(result.extension).toBe('md');
    expect(result.text).toBe(content);
    expect(result.metadata.format).toBe('markdown');
    expect(result.metadata.lineCount).toBe(content.split('\n').length);
    expect(result.metadata.wordCount).toBe(7);
    expect(result.truncated).toBe(false);
  });

  it('支持 .markdown 扩展名', async () => {
    const filePath = await writeTextFixture(tempDir, 'doc.markdown', '# 标题\n正文');
    const result = await parseDocument(filePath);
    expect(result.extension).toBe('markdown');
    expect(result.metadata.format).toBe('markdown');
    expect(result.text).toBe('# 标题\n正文');
  });

  it('空 txt 文件返回空文本与完整元数据', async () => {
    const filePath = await writeTextFixture(tempDir, 'empty.txt', '');
    const result = await parseDocument(filePath);
    expect(result.text).toBe('');
    expect(result.truncated).toBe(false);
    expect(result.unsupported).toBe(false);
    expect(result.metadata.format).toBe('txt');
    expect(result.metadata.charCount).toBe(0);
    expect(result.metadata.originalCharCount).toBe(0);
    expect(result.metadata.lineCount).toBe(0);
    expect(result.metadata.wordCount).toBe(0);
  });

  it('扩展名大小写不敏感：大写文件名也能解析', async () => {
    const filePath = await writeTextFixture(tempDir, 'UPPER.TXT', 'Hi');
    const result = await parseDocument(filePath);
    expect(result.fileName).toBe('UPPER.TXT');
    expect(result.extension).toBe('txt');
    expect(result.text).toBe('Hi');
  });

  it('默认按 20000 字符截断，并标记 truncated / charCount / originalCharCount', async () => {
    const longContent = 'a'.repeat(DEFAULT_MAX_CHARS + 5);
    const filePath = await writeTextFixture(tempDir, 'long.txt', longContent);
    const result = await parseDocument(filePath);
    expect(result.text.length).toBe(DEFAULT_MAX_CHARS);
    expect(result.truncated).toBe(true);
    expect(result.metadata.charCount).toBe(DEFAULT_MAX_CHARS);
    expect(result.metadata.originalCharCount).toBe(longContent.length);

    const exactContent = 'b'.repeat(DEFAULT_MAX_CHARS);
    const exactPath = await writeTextFixture(tempDir, 'exact.txt', exactContent);
    const exact = await parseDocument(exactPath);
    expect(exact.truncated).toBe(false);
    expect(exact.text.length).toBe(DEFAULT_MAX_CHARS);
  });

  it('maxChars 选项：截断、恰好等于上限、0、负数与小数', async () => {
    const filePath = await writeTextFixture(tempDir, 'abc.txt', 'abcdefghij');

    const cut = await parseDocument(filePath, { maxChars: 4 });
    expect(cut.text).toBe('abcd');
    expect(cut.truncated).toBe(true);
    expect(cut.metadata.charCount).toBe(4);
    expect(cut.metadata.originalCharCount).toBe(10);

    const exact = await parseDocument(filePath, { maxChars: 10 });
    expect(exact.text).toBe('abcdefghij');
    expect(exact.truncated).toBe(false);
    expect(exact.metadata.originalCharCount).toBe(10);
    expect(exact.metadata.charCount).toBe(10);

    const zero = await parseDocument(filePath, { maxChars: 0 });
    expect(zero.text).toBe('');
    expect(zero.truncated).toBe(true);
    expect(zero.metadata.charCount).toBe(0);
    expect(zero.metadata.originalCharCount).toBe(10);

    const negative = await parseDocument(filePath, { maxChars: -3 });
    expect(negative.text).toBe('');
    expect(negative.truncated).toBe(true);

    const fractional = await parseDocument(filePath, { maxChars: 3.9 });
    expect(fractional.text).toBe('abc');
    expect(fractional.truncated).toBe(true);

    const unlimited = await parseDocument(filePath, { maxChars: Number.POSITIVE_INFINITY });
    expect(unlimited.text).toBe('abcdefghij');
    expect(unlimited.truncated).toBe(false);

    const nan = await parseDocument(filePath, { maxChars: Number.NaN });
    expect(nan.text).toBe('abcdefghij');
    expect(nan.truncated).toBe(false);
  });

  it('截断不会切断 UTF-16 代理对', async () => {
    const filePath = await writeTextFixture(tempDir, 'emoji.txt', 'a😀b');
    const result = await parseDocument(filePath, { maxChars: 2 });
    expect(result.text).toBe('a');
    expect(result.truncated).toBe(true);
    expect(result.metadata.charCount).toBe(1);
    expect(result.metadata.originalCharCount).toBe(4);
  });

  it('文件不存在抛出 DOC_PARSE_FAILED / 文件不存在', async () => {
    const missingPath = path.join(tempDir, 'missing.txt');
    await expectParseError(parseDocument(missingPath), {
      code: 'DOC_PARSE_FAILED',
      message: '文件不存在',
      retriable: true,
    });
    // stat 先于扩展名判断：不存在的不支持类型也报文件不存在
    await expectParseError(parseDocument(path.join(tempDir, 'missing.xyz')), {
      code: 'DOC_PARSE_FAILED',
      message: '文件不存在',
    });
  });

  it('目录路径抛出 DOC_PARSE_FAILED', async () => {
    const dirPath = path.join(tempDir, 'a-directory');
    await mkdir(dirPath);
    await expectParseError(parseDocument(dirPath), {
      code: 'DOC_PARSE_FAILED',
      message: '目录',
    });
  });

  it('pptx 抛出 DOC_UNSUPPORTED 与约定提示文案', async () => {
    const filePath = await writeBytesFixture(tempDir, 'slides.pptx', new Uint8Array([1, 2, 3]));
    await expectParseError(parseDocument(filePath), {
      code: 'DOC_UNSUPPORTED',
      message: PPTX_UNSUPPORTED_MESSAGE,
      retriable: false,
    });
    expect(PPTX_UNSUPPORTED_MESSAGE).toBe('PPTX 暂不支持，将在后续版本开放');

    const upperPath = await writeBytesFixture(tempDir, 'SLIDES.PPTX', new Uint8Array([1]));
    await expectParseError(parseDocument(upperPath), {
      code: 'DOC_UNSUPPORTED',
      message: PPTX_UNSUPPORTED_MESSAGE,
    });
  });

  it('未知扩展名/缺少扩展名抛出 DOC_UNSUPPORTED', async () => {
    const pngPath = await writeBytesFixture(tempDir, 'photo.png', new Uint8Array([137, 80, 78, 71]));
    await expectParseError(parseDocument(pngPath), {
      code: 'DOC_UNSUPPORTED',
      message: '.png',
      retriable: false,
    });

    const noExtPath = await writeTextFixture(tempDir, 'README', 'readme');
    await expectParseError(parseDocument(noExtPath), {
      code: 'DOC_UNSUPPORTED',
      message: '缺少扩展名',
    });
  });

  it('超过 5MB 的文件抛出 DOC_PARSE_FAILED / 文件过大', async () => {
    const hugePath = await writeBytesFixture(tempDir, 'huge.txt', new Uint8Array(MAX_FILE_BYTES + 1).fill(65));
    await expectParseError(parseDocument(hugePath), {
      code: 'DOC_PARSE_FAILED',
      message: '文件过大',
    });
  });

  it('已取消的 AbortSignal 在开始时抛出 CHAT_CANCELLED', async () => {
    const filePath = await writeTextFixture(tempDir, 'cancel.txt', 'content');
    const controller = new AbortController();
    controller.abort();
    await expectParseError(parseDocument(filePath, { signal: controller.signal }), {
      code: 'CHAT_CANCELLED',
      message: '文档解析已取消',
      retriable: false,
    });
    // 开始检查先于 stat：即使文件不存在也报取消
    await expectParseError(parseDocument(path.join(tempDir, 'nope.txt'), { signal: controller.signal }), {
      code: 'CHAT_CANCELLED',
    });
  });

  it('未触发的 AbortSignal 不影响正常解析', async () => {
    const filePath = await writeTextFixture(tempDir, 'signal-ok.txt', 'ok');
    const controller = new AbortController();
    const result = await parseDocument(filePath, { signal: controller.signal });
    expect(result.text).toBe('ok');
  });
});
