import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DocumentParseError,
  getSupportedExtensions,
  isSupportedExtension,
  parseDocument,
  registerParser,
} from '../src/index';
import type { DocumentParser } from '../src/index';
import { createTempDir, expectParseError, removeTempDir, writeTextFixture } from './helpers';

describe('registerParser 与自定义解析器', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await createTempDir();
  });

  afterAll(async () => {
    await removeTempDir(tempDir);
  });

  it('注册自定义扩展名后可被识别与分发，并统一应用 maxChars 与元数据', async () => {
    const fixturePath = await writeTextFixture(tempDir, 'sample.foo', 'ignored by custom parser');
    const customParser: DocumentParser = {
      extensions: ['.FOO'],
      async parse() {
        return {
          fileName: 'wrong-name',
          path: 'relative-path',
          extension: 'foo',
          text: 'custom content',
          metadata: { fooCount: 1 },
          truncated: false,
          unsupported: false,
        };
      },
    };
    registerParser(customParser);

    expect(isSupportedExtension('.FOO')).toBe(true);
    expect(isSupportedExtension('foo')).toBe(true);
    expect(getSupportedExtensions()).toContain('foo');
    expect(getSupportedExtensions().slice(0, 7)).toEqual(['txt', 'md', 'markdown', 'pdf', 'docx', 'xlsx', 'csv']);

    const result = await parseDocument(fixturePath, { maxChars: 6 });
    expect(result.fileName).toBe('sample.foo');
    expect(result.path).toBe(fixturePath);
    expect(result.extension).toBe('foo');
    expect(result.text).toBe('custom');
    expect(result.truncated).toBe(true);
    expect(result.metadata.format).toBe('foo');
    expect(result.metadata.fooCount).toBe(1);
    expect(result.metadata.originalCharCount).toBe('custom content'.length);
    expect(result.metadata.charCount).toBe(6);

    const full = await parseDocument(fixturePath);
    expect(full.text).toBe('custom content');
    expect(full.truncated).toBe(false);
  });

  it('自定义解析器抛出原始异常时归类为 INTERNAL_ERROR（不泄漏原始异常）', async () => {
    const fixturePath = await writeTextFixture(tempDir, 'boom.boom', 'x');
    registerParser({
      extensions: ['boom'],
      async parse() {
        throw new Error('unexpected failure');
      },
    });
    const error = await expectParseError(parseDocument(fixturePath), {
      code: 'INTERNAL_ERROR',
      message: 'unexpected failure',
      retriable: true,
    });
    expect(error).toBeInstanceOf(DocumentParseError);
  });

  it('自定义解析器抛出 EACCES 时归类为 PERMISSION_DENIED', async () => {
    const fixturePath = await writeTextFixture(tempDir, 'denied.denied', 'x');
    registerParser({
      extensions: ['denied'],
      async parse() {
        const error = new Error('access denied') as Error & { code?: string };
        error.code = 'EACCES';
        throw error;
      },
    });
    await expectParseError(parseDocument(fixturePath), {
      code: 'PERMISSION_DENIED',
      message: '没有权限',
      retriable: false,
    });
  });

  it('自定义解析器读取后取消信号触发 -> 解析完成后抛出 CHAT_CANCELLED', async () => {
    const fixturePath = await writeTextFixture(tempDir, 'cancel.late', 'x');
    const controller = new AbortController();
    registerParser({
      extensions: ['late'],
      async parse(filePath) {
        controller.abort();
        return {
          fileName: 'cancel.late',
          path: filePath,
          extension: 'late',
          text: 'should not be returned',
          metadata: {},
          truncated: false,
          unsupported: false,
        };
      },
    });
    await expectParseError(parseDocument(fixturePath, { signal: controller.signal }), {
      code: 'CHAT_CANCELLED',
      message: '文档解析已取消',
    });
  });

  it('registerParser 拒绝无效入参', () => {
    expect(() => registerParser({ extensions: [], parse: async () => ({}) as never })).toThrow(TypeError);
    expect(() => registerParser(null as unknown as DocumentParser)).toThrow(TypeError);
    expect(() =>
      registerParser({ extensions: ['..'], parse: async () => ({}) as never }),
    ).toThrow(TypeError);
  });
});
