import { mkdir, readFile, realpath, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuddyError } from '@deskbuddy/core';
import { parseDocument, registerParser } from '@deskbuddy/parser';
import type * as ParserModule from '@deskbuddy/parser';
import type { DocumentParseResult, DocumentSummaryData, ErrorCode, PluginResult } from '@deskbuddy/types';
import documentSummaryPlugin, {
  documentSummaryManifest,
  documentSummaryPlugin as namedPlugin,
} from '../src/index';
import type { ReadDocumentData } from '../src/index';
import { checkRealRelativePath } from '../src/tools/loadDocument';
import type { ConfirmInput, SummarizeInput, TempWorkspace } from './helpers';
import { createFakeContext, createTempWorkspace, writeFixture } from './helpers';

vi.mock('@deskbuddy/parser', async (importOriginal) => {
  const actual = await importOriginal<typeof ParserModule>();
  return {
    ...actual,
    parseDocument: vi.fn(actual.parseDocument),
  };
});

const HELLO_CONTENT = 'Sylvie 文档摘要测试。\n第二行内容。';
const NOTE_CONTENT = '# 标题\n\n这是 Markdown 正文，包含 **重点**。';
const LONG_LENGTH = 1500;
const LONG_12500_LENGTH = 12_500;
const PRIVACY_MESSAGE = '隐私模式已开启：文档正文不会上传给模型，已阻止读取与摘要';
const STANDARD_UNSUPPORTED_MESSAGE =
  '暂不支持解析该文件类型，请转换为 txt/md/pdf/docx/xlsx/csv 后再试（不会编造文件内容）';

let ws: TempWorkspace;
let helloTxt: string;
let noteMd: string;
let slidesPptx: string;
let binaryExe: string;
let brokenDocx: string;
let emptyTxt: string;
let whitespaceTxt: string;
let longTxt: string;
let long12500: string;
let outsideFile: string;

function requireError(result: PluginResult) {
  expect(result.ok).toBe(false);
  expect(result.error).toBeDefined();
  const error = result.error;
  if (error === undefined) {
    throw new Error('预期返回 error，但结果为 undefined');
  }
  return error;
}

function requireData<T>(result: PluginResult): T {
  expect(result.ok).toBe(true);
  return result.data as T;
}

function expectFailure(
  result: PluginResult,
  tool: string,
  code: ErrorCode,
  message: string | RegExp,
  retriable: boolean,
): void {
  expect(result.ok).toBe(false);
  expect(result.tool).toBe(tool);
  expect(result.data).toBeNull();
  expect(result.cardType).toBeUndefined();
  const error = requireError(result);
  expect(error.code).toBe(code);
  expect(error.retriable).toBe(retriable);
  if (typeof message === 'string') {
    expect(error.message).toBe(message);
  } else {
    expect(error.message).toMatch(message);
  }
  expect(result.message).toBe(error.message);
}

describe('document-summary 清单与入口', () => {
  it('manifest 与 plugin.json 完全一致，字段符合约定', async () => {
    const raw = await readFile(new URL('../plugin.json', import.meta.url), 'utf8');
    const pluginJson: unknown = JSON.parse(raw);
    expect(pluginJson).toEqual(documentSummaryManifest);

    expect(documentSummaryManifest.id).toBe('document-summary');
    expect(documentSummaryManifest.name).toBe('文档摘要');
    expect(documentSummaryManifest.version).toBe('0.1.0');
    expect(documentSummaryManifest.permissions).toEqual(['fs:read', 'llm:summarize']);
    expect(documentSummaryManifest.cards).toEqual(['document-summary', 'document-read']);
    expect(documentSummaryManifest.tools.map((tool) => tool.name)).toEqual([
      'read_document',
      'summarize_document',
    ]);
    expect(documentSummaryManifest.hooks).toEqual({});
    expect(documentSummaryManifest.entry).toBe('./src/index.ts');
    expect(documentSummaryManifest.settings?.[0]).toEqual({
      key: 'defaultMaxChars',
      label: '默认发送给模型的文本上限（字符）',
      type: 'number',
      default: 12_000,
    });
    expect(documentSummaryManifest.tools[0]?.parameters.required).toEqual(['path']);
    expect(documentSummaryManifest.tools[1]?.parameters.properties).toHaveProperty('maxLength');
    expect(documentSummaryPlugin).toBe(namedPlugin);
    expect(documentSummaryPlugin.manifest).toBe(documentSummaryManifest);
  });

  it('未知工具返回 PLUGIN_PARAM_INVALID', async () => {
    const ctx = createFakeContext({ root: ws.root });
    const result = await documentSummaryPlugin.execute('no_such_tool', {}, ctx.context);
    expectFailure(result, 'no_such_tool', 'PLUGIN_PARAM_INVALID', '未知工具：no_such_tool', false);
    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(parseDocument).not.toHaveBeenCalled();
  });
});

describe('read_document', () => {
  it('读取 txt 返回统一解析结果、卡片与状态', async () => {
    const ctx = createFakeContext({ root: ws.root });
    const result = await documentSummaryPlugin.execute('read_document', { path: helloTxt }, ctx.context);

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('read_document');
    expect(result.message).toBe(`已读取《hello.txt》，共 ${HELLO_CONTENT.length} 字符`);
    expect(result.cardType).toBe('document-read');
    expect(result.state).toEqual({ state: 'success', emotion: 'focused' });
    expect(result.error).toBeUndefined();

    const data = requireData<ReadDocumentData>(result);
    const canonical = await realpath(helloTxt);
    expect(data.document).toMatchObject({
      fileName: 'hello.txt',
      path: canonical,
      extension: 'txt',
      text: HELLO_CONTENT,
      truncated: false,
      unsupported: false,
    });
    expect(data.document.metadata.format).toBe('txt');
    expect(data.document.metadata.encoding).toBe('utf-8');
    expect(data.document.metadata.lineCount).toBe(2);
    expect(data.document.metadata.charCount).toBe(HELLO_CONTENT.length);

    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(ctx.suggestPetStateMock).not.toHaveBeenCalled();
    expect(parseDocument).toHaveBeenCalledTimes(1);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[0]).toBe(canonical);
  });

  it('读取 markdown 保留正文并返回正确扩展名与格式', async () => {
    const ctx = createFakeContext({ root: ws.root });
    const result = await documentSummaryPlugin.execute('read_document', { path: noteMd }, ctx.context);

    const data = requireData<ReadDocumentData>(result);
    expect(data.document.fileName).toBe('note.md');
    expect(data.document.extension).toBe('md');
    expect(data.document.text).toBe(NOTE_CONTENT);
    expect(data.document.metadata.format).toBe('markdown');
    expect(result.cardType).toBe('document-read');
  });

  it('uploadDocumentConfirmed=false 时先确认，拒绝后返回 PERMISSION_DENIED', async () => {
    const ctx = createFakeContext({
      root: ws.root,
      uploadDocumentConfirmed: false,
      confirm: async () => ({ approved: false }),
    });
    const result = await documentSummaryPlugin.execute('read_document', { path: helloTxt }, ctx.context);

    expectFailure(result, 'read_document', 'PERMISSION_DENIED', '已取消：文档内容未上传', false);
    expect(ctx.confirmMock).toHaveBeenCalledTimes(1);
    const request: ConfirmInput | undefined = ctx.confirmMock.mock.calls[0]?.[0];
    expect(request).toBeDefined();
    if (request !== undefined) {
      expect(request.tool).toBe('read_document');
      expect(request.title).toBe('上传文档正文前确认');
      expect(request.message).toBe('即将读取《hello.txt》的正文并发送给云端模型处理，是否允许？');
      expect(request.rememberable).toBe(true);
      expect(request.details).toEqual({
        fileName: 'hello.txt',
        path: await realpath(helloTxt),
        sizeBytes: String(Buffer.byteLength(HELLO_CONTENT, 'utf8')),
      });
    }
    expect(parseDocument).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('文档摘要测试');
  });

  it('uploadDocumentConfirmed=false 且确认通过后读取成功', async () => {
    const ctx = createFakeContext({ root: ws.root, uploadDocumentConfirmed: false });
    const result = await documentSummaryPlugin.execute('read_document', { path: helloTxt }, ctx.context);

    expect(result.ok).toBe(true);
    const data = requireData<ReadDocumentData>(result);
    expect(data.document.text).toBe(HELLO_CONTENT);
    expect(ctx.confirmMock).toHaveBeenCalledTimes(1);
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(parseDocument).toHaveBeenCalledTimes(1);
  });
});

describe('隐私模式与上传前确认', () => {
  it('隐私模式开启时两种工具都被阻止，不确认、不解析、不摘要、不泄漏正文', async () => {
    const ctx = createFakeContext({
      root: ws.root,
      privacyMode: true,
      uploadDocumentConfirmed: false,
    });

    const readResult = await documentSummaryPlugin.execute('read_document', { path: helloTxt }, ctx.context);
    expectFailure(readResult, 'read_document', 'PERMISSION_DENIED', PRIVACY_MESSAGE, false);

    // 使用不支持的 pptx 证明隐私判断先于解析器：若进入解析会得到 DOC_UNSUPPORTED
    const summarizeResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: slidesPptx },
      ctx.context,
    );
    expectFailure(summarizeResult, 'summarize_document', 'PERMISSION_DENIED', PRIVACY_MESSAGE, false);

    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(parseDocument).not.toHaveBeenCalled();
    expect(JSON.stringify(readResult)).not.toContain('文档摘要测试');
    expect(JSON.stringify(summarizeResult)).not.toContain('PPTX');
  });

  it('摘要前用户拒绝确认：返回 PERMISSION_DENIED，不解析也不调用摘要', async () => {
    const ctx = createFakeContext({
      root: ws.root,
      uploadDocumentConfirmed: false,
      confirm: async () => ({ approved: false }),
    });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );

    expectFailure(result, 'summarize_document', 'PERMISSION_DENIED', '已取消：文档内容未上传', false);
    expect(ctx.confirmMock).toHaveBeenCalledTimes(1);
    expect(parseDocument).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('文档摘要测试');
  });

  it('确认通过后调用摘要并把正文传给宿主', async () => {
    const ctx = createFakeContext({ root: ws.root, uploadDocumentConfirmed: false });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );

    expect(result.ok).toBe(true);
    expect(ctx.confirmMock).toHaveBeenCalledTimes(1);
    const request: ConfirmInput | undefined = ctx.confirmMock.mock.calls[0]?.[0];
    expect(request?.tool).toBe('summarize_document');
    expect(request?.message).toBe('即将读取《hello.txt》的正文并发送给云端模型处理，是否允许？');
    expect(ctx.summarizeMock).toHaveBeenCalledTimes(1);
    const input: SummarizeInput | undefined = ctx.summarizeMock.mock.calls[0]?.[0];
    expect(input?.text).toBe(HELLO_CONTENT);
    expect(input?.text).toContain('Sylvie');
    expect(parseDocument).toHaveBeenCalledTimes(1);
  });
});

describe('summarize_document', () => {
  it('uploadDocumentConfirmed=true 时跳过确认并返回完整摘要结果', async () => {
    const summaryRaw = '  \n要点一：测试文档。\n要点二：摘要流程。  \n';
    const ctx = createFakeContext({
      root: ws.root,
      summarize: async () => summaryRaw,
    });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('summarize_document');
    expect(result.message).toBe('已生成《hello.txt》的要点摘要');
    expect(result.cardType).toBe('document-summary');
    expect(result.state).toEqual({ state: 'success', emotion: 'happy' });
    expect(result.error).toBeUndefined();

    const canonical = await realpath(helloTxt);
    const data = requireData<DocumentSummaryData>(result);
    expect(data).toEqual({
      summary: '要点一：测试文档。\n要点二：摘要流程。',
      sourcePath: canonical,
      fileName: 'hello.txt',
      truncated: false,
    });

    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.suggestPetStateMock).toHaveBeenCalledTimes(1);
    expect(ctx.suggestPetStateMock).toHaveBeenCalledWith({ state: 'thinking', emotion: 'focused' });
    expect(ctx.summarizeMock).toHaveBeenCalledTimes(1);
    const input: SummarizeInput | undefined = ctx.summarizeMock.mock.calls[0]?.[0];
    expect(input).toEqual({
      path: canonical,
      fileName: 'hello.txt',
      text: HELLO_CONTENT,
      maxLength: 600,
      signal: undefined,
    });
  });

  it('摘要服务抛出 BuddyError 时保留错误码、消息前缀与可重试标记', async () => {
    const authCtx = createFakeContext({
      root: ws.root,
      summarize: async () => {
        throw new BuddyError('AUTH_INVALID_KEY', 'API Key 无效或未配置');
      },
    });
    const authResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      authCtx.context,
    );
    expectFailure(
      authResult,
      'summarize_document',
      'AUTH_INVALID_KEY',
      '生成摘要失败：API Key 无效或未配置',
      false,
    );

    const networkCtx = createFakeContext({
      root: ws.root,
      summarize: async () => {
        throw new BuddyError('AUTH_NETWORK', '网络连接失败');
      },
    });
    const networkResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      networkCtx.context,
    );
    expectFailure(
      networkResult,
      'summarize_document',
      'AUTH_NETWORK',
      '生成摘要失败：网络连接失败',
      true,
    );

    const permissionCtx = createFakeContext({
      root: ws.root,
      summarize: async () => {
        throw new BuddyError('PERMISSION_DENIED', '模型拒绝处理');
      },
    });
    const permissionResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      permissionCtx.context,
    );
    expectFailure(
      permissionResult,
      'summarize_document',
      'PERMISSION_DENIED',
      '生成摘要失败：模型拒绝处理',
      false,
    );
  });

  it('摘要服务抛普通异常或 AbortError 时分别归为 INTERNAL_ERROR 与 CHAT_CANCELLED', async () => {
    const genericCtx = createFakeContext({
      root: ws.root,
      summarize: async () => {
        throw new Error('boom');
      },
    });
    const genericResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      genericCtx.context,
    );
    expectFailure(genericResult, 'summarize_document', 'INTERNAL_ERROR', '生成摘要失败：boom', false);

    const abortCtx = createFakeContext({
      root: ws.root,
      summarize: async () => {
        const error = new Error('请求已中止');
        error.name = 'AbortError';
        throw error;
      },
    });
    const abortResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      abortCtx.context,
    );
    expectFailure(
      abortResult,
      'summarize_document',
      'CHAT_CANCELLED',
      '生成摘要失败：请求已中止',
      false,
    );
  });

  it('模型返回空白摘要时返回 PLUGIN_FAILED', async () => {
    const ctx = createFakeContext({
      root: ws.root,
      summarize: async () => '   \n\t  ',
    });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );
    expectFailure(result, 'summarize_document', 'PLUGIN_FAILED', '模型未返回摘要内容', true);
  });

  it('宿主未提供摘要能力时返回 PLUGIN_FAILED', async () => {
    const ctx = createFakeContext({ root: ws.root, omitSummarize: true });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );
    expectFailure(result, 'summarize_document', 'PLUGIN_FAILED', '宿主未提供摘要能力', false);
    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
  });

  it('maxLength 默认 600 并钳制到 100~2000', async () => {
    const ctx = createFakeContext({ root: ws.root });
    const cases: Array<{ args: Record<string, unknown>; expected: number }> = [
      { args: {}, expected: 600 },
      { args: { maxLength: 50 }, expected: 100 },
      { args: { maxLength: 5000 }, expected: 2000 },
      { args: { maxLength: 350.9 }, expected: 350 },
    ];

    for (const item of cases) {
      const result = await documentSummaryPlugin.execute(
        'summarize_document',
        { path: helloTxt, ...item.args },
        ctx.context,
      );
      expect(result.ok).toBe(true);
    }

    const lengths = ctx.summarizeMock.mock.calls.map(
      (call) => (call[0] as SummarizeInput | undefined)?.maxLength,
    );
    expect(lengths).toEqual(cases.map((item) => item.expected));
  });
});

describe('路径安全与文件校验', () => {
  it('授权目录外、穿越路径、隐藏目录与相对路径均返回 PERMISSION_DENIED', async () => {
    const hiddenDir = path.join(ws.root, '.hidden');
    await mkdir(hiddenDir, { recursive: true });
    const hiddenFile = await writeFixture(hiddenDir, 'secret.txt', 'HIDDEN_SECRET');
    const traversal = `${ws.root}/../${path.basename(ws.outsideDir)}/secret.txt`;

    const ctx = createFakeContext({ root: ws.root });
    const candidates = [outsideFile, traversal, hiddenFile, 'hello.txt', '../secret.txt'];
    for (const candidate of candidates) {
      const readResult = await documentSummaryPlugin.execute(
        'read_document',
        { path: candidate },
        ctx.context,
      );
      expectFailure(readResult, 'read_document', 'PERMISSION_DENIED', '只能读取授权目录内的文件', false);

      const summarizeResult = await documentSummaryPlugin.execute(
        'summarize_document',
        { path: candidate },
        ctx.context,
      );
      expectFailure(
        summarizeResult,
        'summarize_document',
        'PERMISSION_DENIED',
        '只能读取授权目录内的文件',
        false,
      );
    }

    const noDirCtx = createFakeContext({ root: ws.root, authorizedDirs: [] });
    const noDirResult = await documentSummaryPlugin.execute(
      'read_document',
      { path: helloTxt },
      noDirCtx.context,
    );
    expectFailure(noDirResult, 'read_document', 'PERMISSION_DENIED', '只能读取授权目录内的文件', false);

    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(parseDocument).not.toHaveBeenCalled();
  });

  it('checkRealRelativePath 拒绝 ..、绝对路径与隐藏/系统目录，普通相对路径通过', () => {
    const absolute = path.resolve(ws.root, 'hello.txt');
    for (const candidate of ['..', '../secret.txt', '..\\secret.txt', absolute]) {
      const check = checkRealRelativePath(candidate);
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.error).toBe('outside');
        expect(check.message).toBe('路径越界或指向未授权位置');
      }
    }

    for (const candidate of [
      '.hidden/secret.txt',
      '.git/config',
      'sub/AppData/secret.txt',
      'dir\\appdata\\x.txt',
    ]) {
      const check = checkRealRelativePath(candidate);
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.error).toBe('hidden');
        expect(check.message).toBe('不允许访问隐藏或系统目录');
      }
    }

    for (const candidate of ['', 'hello.txt', 'sub/dir/note.md', 'sub\\dir\\note.md']) {
      expect(checkRealRelativePath(candidate)).toEqual({ ok: true });
    }
  });

  it('普通名称软链接/目录联接指向隐藏目录时被真实路径二次校验拒绝', async () => {
    const hiddenDir = path.join(ws.root, '.hidden');
    await mkdir(hiddenDir, { recursive: true });
    await writeFixture(hiddenDir, 'secret.txt', 'HIDDEN_AFTER_REALPATH');
    const linkDir = path.join(ws.root, 'innocent-link');
    let linked = false;
    try {
      await symlink(hiddenDir, linkDir, 'junction');
      linked = true;
    } catch {
      try {
        await symlink(hiddenDir, linkDir, 'dir');
        linked = true;
      } catch {
        // Windows 未开启开发者模式等环境可能无权创建链接，此时由纯函数用例覆盖该校验
      }
    }
    if (!linked) return;

    const ctx = createFakeContext({ root: ws.root });
    const target = path.join(linkDir, 'secret.txt');
    for (const tool of ['read_document', 'summarize_document']) {
      const result = await documentSummaryPlugin.execute(tool, { path: target }, ctx.context);
      expectFailure(result, tool, 'PERMISSION_DENIED', '不允许访问隐藏或系统目录', false);
    }
    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(parseDocument).not.toHaveBeenCalled();
  });

  it('符号链接/目录联接指向授权目录外时被真实路径校验拦截', async () => {
    let linkPath = path.join(ws.root, 'link-to-outside.txt');
    let linked = false;
    try {
      await symlink(outsideFile, linkPath, 'file');
      linked = true;
    } catch {
      // Windows 未开启开发者模式等环境可能无权创建文件符号链接，退而测试无需特权的目录联接
      try {
        const junctionPath = path.join(ws.root, 'outside-junction');
        await symlink(ws.outsideDir, junctionPath, 'junction');
        linkPath = path.join(junctionPath, 'secret.txt');
        linked = true;
      } catch {
        // 两种链接均无法创建时跳过该用例
      }
    }
    if (!linked) return;

    const ctx = createFakeContext({ root: ws.root });
    const readResult = await documentSummaryPlugin.execute('read_document', { path: linkPath }, ctx.context);
    expectFailure(readResult, 'read_document', 'PERMISSION_DENIED', '路径越界或指向未授权位置', false);

    const summarizeResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: linkPath },
      ctx.context,
    );
    expectFailure(
      summarizeResult,
      'summarize_document',
      'PERMISSION_DENIED',
      '路径越界或指向未授权位置',
      false,
    );

    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(parseDocument).not.toHaveBeenCalled();
  });

  it('文件不存在或路径为目录时返回 DOC_PARSE_FAILED', async () => {
    const ctx = createFakeContext({ root: ws.root, uploadDocumentConfirmed: false });
    const missingPath = path.join(ws.root, 'missing.txt');

    for (const tool of ['read_document', 'summarize_document']) {
      const missingResult = await documentSummaryPlugin.execute(tool, { path: missingPath }, ctx.context);
      expectFailure(missingResult, tool, 'DOC_PARSE_FAILED', '文件不存在或无法访问', false);
    }

    const dirResult = await documentSummaryPlugin.execute('read_document', { path: ws.root }, ctx.context);
    expectFailure(dirResult, 'read_document', 'DOC_PARSE_FAILED', '目标路径不是普通文件，无法读取', false);

    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(parseDocument).not.toHaveBeenCalled();
  });

  it('空文件与纯空白文本返回 DOC_PARSE_FAILED', async () => {
    const ctx = createFakeContext({ root: ws.root });

    for (const emptyPath of [emptyTxt, whitespaceTxt]) {
      const readResult = await documentSummaryPlugin.execute(
        'read_document',
        { path: emptyPath },
        ctx.context,
      );
      expectFailure(readResult, 'read_document', 'DOC_PARSE_FAILED', '未能从文档中提取到文本内容', false);

      const summarizeResult = await documentSummaryPlugin.execute(
        'summarize_document',
        { path: emptyPath },
        ctx.context,
      );
      expectFailure(
        summarizeResult,
        'summarize_document',
        'DOC_PARSE_FAILED',
        '未能从文档中提取到文本内容',
        false,
      );
    }

    expect(parseDocument).toHaveBeenCalledTimes(4);
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
  });

  it('不支持的扩展名返回 DOC_UNSUPPORTED 且不调用摘要', async () => {
    const ctx = createFakeContext({ root: ws.root });

    const pptxResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: slidesPptx },
      ctx.context,
    );
    expectFailure(pptxResult, 'summarize_document', 'DOC_UNSUPPORTED', /PPTX 暂不支持/, false);

    const exeResult = await documentSummaryPlugin.execute('read_document', { path: binaryExe }, ctx.context);
    expectFailure(exeResult, 'read_document', 'DOC_UNSUPPORTED', /不支持的文档格式：\.exe/, false);

    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(ctx.confirmMock).not.toHaveBeenCalled();
  });

  it('解析器返回 unsupported=true 时给出统一不支持提示', async () => {
    registerParser({
      extensions: ['unsupportedx'],
      parse: async (filePath): Promise<DocumentParseResult> => ({
        fileName: path.basename(filePath),
        path: filePath,
        extension: 'unsupportedx',
        text: '',
        metadata: {},
        truncated: false,
        unsupported: true,
      }),
    });
    const filePath = await writeFixture(ws.root, 'weird.unsupportedx', 'placeholder content');
    const ctx = createFakeContext({ root: ws.root });

    for (const tool of ['read_document', 'summarize_document']) {
      const result = await documentSummaryPlugin.execute(tool, { path: filePath }, ctx.context);
      expectFailure(result, tool, 'DOC_UNSUPPORTED', STANDARD_UNSUPPORTED_MESSAGE, false);
    }
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
  });

  it('损坏的 docx 返回 DOC_PARSE_FAILED 且不调用摘要', async () => {
    const ctx = createFakeContext({ root: ws.root });

    for (const tool of ['read_document', 'summarize_document']) {
      const result = await documentSummaryPlugin.execute(tool, { path: brokenDocx }, ctx.context);
      expectFailure(result, tool, 'DOC_PARSE_FAILED', /DOCX/, false);
    }

    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(ctx.confirmMock).not.toHaveBeenCalled();
  });
});

describe('截断与设置', () => {
  it('小 maxChars 被钳制到 500 并标记截断，read/summarize 均生效', async () => {
    const ctx = createFakeContext({ root: ws.root });

    const readResult = await documentSummaryPlugin.execute(
      'read_document',
      { path: longTxt, maxChars: 50 },
      ctx.context,
    );
    expect(readResult.ok).toBe(true);
    expect(readResult.message).toBe('已读取《long.txt》，共 500 字符（已截断）');
    const readData = requireData<ReadDocumentData>(readResult);
    expect(readData.document.text).toBe('a'.repeat(500));
    expect(readData.document.text).toHaveLength(500);
    expect(readData.document.truncated).toBe(true);
    expect(readData.document.metadata.originalCharCount).toBe(LONG_LENGTH);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[1]?.maxChars).toBe(500);

    vi.mocked(parseDocument).mockClear();
    const summarizeResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: longTxt, maxChars: 50 },
      ctx.context,
    );
    expect(summarizeResult.ok).toBe(true);
    const summaryData = requireData<DocumentSummaryData>(summarizeResult);
    expect(summaryData.truncated).toBe(true);
    const input: SummarizeInput | undefined = ctx.summarizeMock.mock.calls[0]?.[0];
    expect(input?.text).toBe('a'.repeat(500));
    expect(input?.text).toHaveLength(500);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[1]?.maxChars).toBe(500);
  });

  it('maxChars 超过上限时钳制到 20000', async () => {
    const ctx = createFakeContext({ root: ws.root });
    const result = await documentSummaryPlugin.execute(
      'read_document',
      { path: longTxt, maxChars: 999_999 },
      ctx.context,
    );

    expect(result.ok).toBe(true);
    const data = requireData<ReadDocumentData>(result);
    expect(data.document.truncated).toBe(false);
    expect(data.document.text).toHaveLength(LONG_LENGTH);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[1]?.maxChars).toBe(20_000);
  });

  it('默认 defaultMaxChars=12000 生效，插件设置可覆盖且非法值回退默认', async () => {
    const defaultCtx = createFakeContext({ root: ws.root });
    const defaultResult = await documentSummaryPlugin.execute(
      'read_document',
      { path: long12500 },
      defaultCtx.context,
    );
    expect(defaultResult.ok).toBe(true);
    expect(defaultResult.message).toBe('已读取《long12500.txt》，共 12000 字符（已截断）');
    const defaultData = requireData<ReadDocumentData>(defaultResult);
    expect(defaultData.document.text).toHaveLength(12_000);
    expect(defaultData.document.truncated).toBe(true);
    expect(defaultData.document.metadata.originalCharCount).toBe(LONG_12500_LENGTH);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[1]?.maxChars).toBe(12_000);

    vi.mocked(parseDocument).mockClear();
    const overrideCtx = createFakeContext({
      root: ws.root,
      pluginSettings: { defaultMaxChars: 600 },
    });
    const overrideResult = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: longTxt },
      overrideCtx.context,
    );
    expect(overrideResult.ok).toBe(true);
    const overrideData = requireData<DocumentSummaryData>(overrideResult);
    expect(overrideData.truncated).toBe(true);
    const input: SummarizeInput | undefined = overrideCtx.summarizeMock.mock.calls[0]?.[0];
    expect(input?.text).toHaveLength(600);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[1]?.maxChars).toBe(600);

    vi.mocked(parseDocument).mockClear();
    const invalidCtx = createFakeContext({
      root: ws.root,
      pluginSettings: { defaultMaxChars: 'not-a-number' },
    });
    const invalidResult = await documentSummaryPlugin.execute(
      'read_document',
      { path: long12500 },
      invalidCtx.context,
    );
    const invalidData = requireData<ReadDocumentData>(invalidResult);
    expect(invalidData.document.text).toHaveLength(12_000);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[1]?.maxChars).toBe(12_000);
  });
});

describe('入参校验与取消', () => {
  it('非法入参返回 PLUGIN_PARAM_INVALID，不触发文件访问与宿主服务', async () => {
    const ctx = createFakeContext({ root: ws.root });
    const cases: Array<{ tool: string; args: unknown; message: string }> = [
      { tool: 'read_document', args: null, message: '工具入参必须为对象' },
      { tool: 'summarize_document', args: ['hello.txt'], message: '工具入参必须为对象' },
      { tool: 'read_document', args: {}, message: '缺少有效参数 path' },
      { tool: 'read_document', args: { path: 123 }, message: '缺少有效参数 path' },
      { tool: 'read_document', args: { path: '   ' }, message: '缺少有效参数 path' },
      {
        tool: 'read_document',
        args: { path: helloTxt, maxChars: '100' },
        message: '参数 maxChars 必须为有效数字',
      },
      {
        tool: 'read_document',
        args: { path: helloTxt, maxChars: Number.NaN },
        message: '参数 maxChars 必须为有效数字',
      },
      {
        tool: 'summarize_document',
        args: { path: helloTxt, maxLength: Number.NaN },
        message: '参数 maxLength 必须为有效数字',
      },
      {
        tool: 'summarize_document',
        args: { path: helloTxt, maxChars: Number.POSITIVE_INFINITY },
        message: '参数 maxChars 必须为有效数字',
      },
    ];

    for (const item of cases) {
      const result = await documentSummaryPlugin.execute(item.tool, item.args, ctx.context);
      expectFailure(result, item.tool, 'PLUGIN_PARAM_INVALID', item.message, false);
    }

    expect(parseDocument).not.toHaveBeenCalled();
    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
    expect(ctx.suggestPetStateMock).not.toHaveBeenCalled();
  });

  it('信号已中止时两种工具均返回 CHAT_CANCELLED 且不触发确认/解析/摘要', async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = createFakeContext({
      root: ws.root,
      uploadDocumentConfirmed: false,
      signal: controller.signal,
    });

    for (const tool of ['read_document', 'summarize_document']) {
      const result = await documentSummaryPlugin.execute(tool, { path: helloTxt }, ctx.context);
      expectFailure(result, tool, 'CHAT_CANCELLED', '文档处理已取消', false);
    }

    expect(ctx.confirmMock).not.toHaveBeenCalled();
    expect(parseDocument).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
  });

  it('确认期间取消时不再解析与摘要', async () => {
    const controller = new AbortController();
    const ctx = createFakeContext({
      root: ws.root,
      uploadDocumentConfirmed: false,
      signal: controller.signal,
      confirm: async () => {
        controller.abort();
        return { approved: true };
      },
    });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );

    expectFailure(result, 'summarize_document', 'CHAT_CANCELLED', '文档处理已取消', false);
    expect(ctx.confirmMock).toHaveBeenCalledTimes(1);
    expect(parseDocument).not.toHaveBeenCalled();
    expect(ctx.summarizeMock).not.toHaveBeenCalled();
  });

  it('摘要返回后若信号已中止则返回 CHAT_CANCELLED', async () => {
    const controller = new AbortController();
    const ctx = createFakeContext({
      root: ws.root,
      signal: controller.signal,
      summarize: async () => {
        controller.abort();
        return '迟到的摘要';
      },
    });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );

    expectFailure(result, 'summarize_document', 'CHAT_CANCELLED', '文档处理已取消', false);
    expect(ctx.summarizeMock).toHaveBeenCalledTimes(1);
  });

  it('表现层建议抛出异常不影响摘要结果', async () => {
    const ctx = createFakeContext({ root: ws.root });
    ctx.suggestPetStateMock.mockImplementation(() => {
      throw new Error('表现层不可用');
    });
    const result = await documentSummaryPlugin.execute(
      'summarize_document',
      { path: helloTxt },
      ctx.context,
    );
    expect(result.ok).toBe(true);
    expect(result.cardType).toBe('document-summary');
  });
});

beforeEach(async () => {
  vi.mocked(parseDocument).mockClear();
  ws = await createTempWorkspace();
  helloTxt = await writeFixture(ws.root, 'hello.txt', HELLO_CONTENT);
  noteMd = await writeFixture(ws.root, 'note.md', NOTE_CONTENT);
  slidesPptx = await writeFixture(ws.root, 'slides.pptx', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]));
  binaryExe = await writeFixture(ws.root, 'binary.exe', new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 3]));
  brokenDocx = await writeFixture(
    ws.root,
    'broken.docx',
    new TextEncoder().encode('this is not a valid docx zip archive'),
  );
  emptyTxt = await writeFixture(ws.root, 'empty.txt', '');
  whitespaceTxt = await writeFixture(ws.root, 'whitespace.txt', '   \n\t  ');
  longTxt = await writeFixture(ws.root, 'long.txt', 'a'.repeat(LONG_LENGTH));
  long12500 = await writeFixture(ws.root, 'long12500.txt', 'b'.repeat(LONG_12500_LENGTH));
  outsideFile = await writeFixture(ws.outsideDir, 'secret.txt', '授权目录外的绝密内容 OUTSIDE_SECRET');
});

afterEach(async () => {
  await ws.cleanup();
});
