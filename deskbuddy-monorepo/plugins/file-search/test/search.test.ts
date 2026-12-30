import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { validatePluginResult } from '@deskbuddy/core';
import type { FileMeta, FileSearchData, PluginResult } from '@deskbuddy/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileSearchPlugin } from '../src';
import type { SearchFilesArgs } from '../src';
import {
  SIZES,
  TIMES,
  createDepthRoot,
  createMainFixture,
  createManyRoot,
  createTestContext,
  tryCreateDirLink,
  tryCreateFileLink,
  type MainFixture,
} from './helpers';

let fixture: MainFixture;
let manyRoot: string;
let depthRoot: string;

beforeAll(async () => {
  fixture = await createMainFixture();
  manyRoot = await createManyRoot(fixture.base, 205);
  depthRoot = await createDepthRoot(fixture.base);
});

afterAll(async () => {
  await fixture.cleanup();
});

async function runSearch(args: SearchFilesArgs, dirs: string[] = [fixture.root], pluginSettings?: Record<string, unknown>) {
  const { context, logger, getAuthorizedDirs } = createTestContext({
    authorizedDirs: dirs,
    ...(pluginSettings ? { pluginSettings } : {}),
  });
  return {
    result: await fileSearchPlugin.execute('search_files', args, context),
    logger,
    getAuthorizedDirs,
  };
}

function searchData(result: PluginResult): FileSearchData {
  expect(result.ok).toBe(true);
  expect(result.tool).toBe('search_files');
  expect(validatePluginResult(result)).toEqual([]);
  return result.data as FileSearchData;
}

function namesOf(files: FileMeta[]): string[] {
  return files.map((file) => file.name);
}

describe('search_files filtering', () => {
  it('matches query case-insensitively and requires all whitespace-separated tokens', async () => {
    const report = searchData((await runSearch({ query: 'REPORT' })).result);
    expect(report.total).toBe(1);
    expect(report.truncated).toBe(false);
    expect(report.files).toEqual([
      {
        name: 'report.docx',
        path: fixture.files.reportDocx,
        extension: 'docx',
        size: SIZES.reportDocx,
        modifiedAt: TIMES.mar,
        isDirectory: false,
      },
    ]);

    const q1 = searchData((await runSearch({ query: 'q1 BUDGET' })).result);
    expect(namesOf(q1.files)).toEqual(['Q1 Budget.xlsx']);
    expect(q1.files[0]).toMatchObject({
      extension: 'xlsx',
      size: SIZES.q1Budget,
      modifiedAt: TIMES.marLater,
      isDirectory: false,
    });

    const multi = searchData((await runSearch({ query: 'deep note' })).result);
    expect(namesOf(multi.files)).toEqual(['deep-note.txt']);

    const readme = searchData((await runSearch({ query: 'readme' })).result);
    expect(namesOf(readme.files)).toEqual(['README.TXT']);
    expect(readme.files[0]?.extension).toBe('txt');
  });

  it('returns success metadata for a matching query and neutral for empty query', async () => {
    const withQuery = (await runSearch({ query: 'report' })).result;
    expect(withQuery.message).toBe('找到 1 个匹配文件');
    expect(withQuery.cardType).toBe('file-list');
    expect(withQuery.state).toEqual({ state: 'success', emotion: 'happy' });

    const emptyQuery = searchData((await runSearch({ query: '   ' })).result);
    expect(emptyQuery.total).toBe(10);
    const noQueryResult = (await runSearch({})).result;
    expect(noQueryResult.state).toEqual({ state: 'success', emotion: 'neutral' });
  });

  it('filters by extensions ignoring case and leading dots', async () => {
    const md = searchData((await runSearch({ extensions: ['md'] })).result);
    expect(namesOf(md.files)).toEqual(['a.md']);
    expect(md.files[0]?.extension).toBe('md');

    const docs = searchData((await runSearch({ extensions: ['.PDF', 'DOCX'] })).result);
    expect(namesOf(docs.files)).toEqual(['report.docx', 'b.pdf']);

    const txt = searchData((await runSearch({ extensions: ['TXT'] })).result);
    expect(namesOf(txt.files).sort()).toEqual(['README.TXT', 'deep-note.txt', 'empty.txt', 'x.txt']);
    for (const file of txt.files) {
      expect(file.extension).toBe('txt');
    }
  });

  it('filters by modification time range inclusively', async () => {
    const boundary = searchData(
      (await runSearch({ timeRange: { from: TIMES.mar, to: TIMES.marLater } })).result,
    );
    expect(namesOf(boundary.files)).toEqual(['Q1 Budget.xlsx', 'report.docx']);

    const febMay = searchData((await runSearch({ timeRange: { from: TIMES.feb, to: TIMES.may } })).result);
    expect(namesOf(febMay.files)).toEqual(['README.TXT', 'image.png', 'Q1 Budget.xlsx', 'report.docx', 'b.pdf']);

    const after = searchData(
      (await runSearch({ timeRange: { from: TIMES.marLater + 1, to: TIMES.apr } })).result,
    );
    expect(namesOf(after.files)).toEqual(['image.png']);
  });

  it('filters by size range inclusively', async () => {
    const mid = searchData((await runSearch({ sizeRange: { min: 500, max: 1000 } })).result);
    expect(namesOf(mid.files)).toEqual(['Q1 Budget.xlsx', 'report.docx']);

    const exact = searchData((await runSearch({ sizeRange: { min: 2048, max: 2048 } })).result);
    expect(namesOf(exact.files)).toEqual(['b.pdf']);

    const empty = searchData((await runSearch({ sizeRange: { max: 0 } })).result);
    expect(namesOf(empty.files)).toEqual(['empty.txt']);
    expect(empty.files[0]?.size).toBe(0);

    const combined = searchData(
      (await runSearch({ query: 'q1', sizeRange: { min: 400, max: 600 } })).result,
    );
    expect(namesOf(combined.files)).toEqual(['Q1 Budget.xlsx']);
  });

  it('sorts results according to sort mode (default modified_desc)', async () => {
    const range = { from: TIMES.feb, to: TIMES.may };

    const defaults = searchData((await runSearch({ timeRange: range })).result);
    expect(namesOf(defaults.files)).toEqual(['README.TXT', 'image.png', 'Q1 Budget.xlsx', 'report.docx', 'b.pdf']);

    const modifiedAsc = searchData((await runSearch({ timeRange: range, sort: 'modified_asc' })).result);
    expect(namesOf(modifiedAsc.files)).toEqual(['b.pdf', 'report.docx', 'Q1 Budget.xlsx', 'image.png', 'README.TXT']);

    const nameAsc = searchData((await runSearch({ timeRange: range, sort: 'name_asc' })).result);
    expect(namesOf(nameAsc.files)).toEqual(['b.pdf', 'image.png', 'Q1 Budget.xlsx', 'README.TXT', 'report.docx']);

    const sizeDesc = searchData((await runSearch({ timeRange: range, sort: 'size_desc' })).result);
    expect(namesOf(sizeDesc.files)).toEqual(['b.pdf', 'report.docx', 'Q1 Budget.xlsx', 'image.png', 'README.TXT']);
  });

  it('skips dot/system/hidden names and never returns them', async () => {
    const all = searchData((await runSearch({})).result);
    expect(all.total).toBe(10);
    expect(namesOf(all.files)).toEqual([
      'empty.txt',
      'big.bin',
      'x.txt',
      'deep-note.txt',
      'README.TXT',
      'image.png',
      'Q1 Budget.xlsx',
      'report.docx',
      'b.pdf',
      'a.md',
    ]);
    const relatives = all.files.map((file) => path.relative(fixture.root, file.path).replace(/\\/g, '/'));
    expect(relatives).not.toEqual(
      expect.arrayContaining([
        expect.stringMatching(/(^|\/)\.hidden/),
        expect.stringMatching(/(^|\/)AppData/),
        expect.stringMatching(/(^|\/)\.env$/),
        expect.stringMatching(/(^|\/)\.hidden-note\.txt$/),
      ]),
    );
    for (const file of all.files) {
      expect(file.path.startsWith(fixture.root)).toBe(true);
      expect(file.isDirectory).toBe(false);
    }

    const secrets = searchData((await runSearch({ query: 'secret' })).result);
    expect(secrets.total).toBe(0);
    const system = searchData((await runSearch({ query: 'system' })).result);
    expect(system.total).toBe(0);
    const hiddenNote = searchData((await runSearch({ query: 'hidden-note' })).result);
    expect(hiddenNote.total).toBe(0);
  });

  it('returns structured success for zero matches', async () => {
    const result = (await runSearch({ query: 'no-such-file-xyz' })).result;
    expect(result).toEqual({
      ok: true,
      tool: 'search_files',
      data: { files: [], total: 0, truncated: false },
      message: '没有找到符合条件的文件',
      cardType: 'file-list',
      state: { state: 'success', emotion: 'neutral' },
    });
    expect(validatePluginResult(result)).toEqual([]);
  });

  it('applies the 12-level depth limit', async () => {
    const { context } = createTestContext({ authorizedDirs: [depthRoot] });
    const ok = await fileSearchPlugin.execute('search_files', { query: 'ok-depth' }, context);
    expect(searchData(ok).total).toBe(1);
    const tooDeep = await fileSearchPlugin.execute('search_files', { query: 'too-deep' }, context);
    expect(searchData(tooDeep).total).toBe(0);
  });
});

describe('search_files directory argument and security', () => {
  it('restricts search to a subdirectory inside an authorized root', async () => {
    const { result } = await runSearch({ directory: fixture.dirs.notes });
    const data = searchData(result);
    expect(data.total).toBe(2);
    expect(namesOf(data.files)).toEqual(['b.pdf', 'a.md']);
    for (const file of data.files) {
      expect(path.dirname(file.path)).toBe(fixture.dirs.notes);
    }
    expect(result.state).toEqual({ state: 'success', emotion: 'neutral' });

    const deep = searchData((await runSearch({ directory: fixture.dirs.docs, query: 'deep' })).result);
    expect(namesOf(deep.files)).toEqual(['deep-note.txt']);

    const rootItself = searchData((await runSearch({ directory: fixture.root })).result);
    expect(rootItself.total).toBe(10);

    // 规范化后仍在授权根内的 ".." 路径允许
    const normalizedInside = searchData(
      (await runSearch({ directory: path.join(fixture.dirs.nested, '..') })).result,
    );
    expect(normalizedInside.total).toBe(3);
  });

  it('rejects directories outside the authorized roots with PERMISSION_DENIED', async () => {
    const cases = [
      fixture.outsideRoot,
      path.join(fixture.root, '..', 'outside'),
      path.join(fixture.dirs.notes, '..', '..', 'outside'),
      '../outside',
      fixture.missingRoot,
    ];
    for (const directory of cases) {
      const result = (await runSearch({ directory })).result;
      expect(result.ok).toBe(false);
      expect(result.tool).toBe('search_files');
      expect(result.data).toBeNull();
      expect(result.error?.code).toBe('PERMISSION_DENIED');
      expect(result.error?.retriable).toBe(false);
      expect(validatePluginResult(result)).toEqual([]);
    }
  });

  it('rejects hidden/system directories, non-directories and missing directories', async () => {
    for (const directory of [path.join(fixture.root, '.hidden'), path.join(fixture.root, 'AppData')]) {
      const hidden = (await runSearch({ directory })).result;
      expect(hidden.ok).toBe(false);
      expect(hidden.error?.code).toBe('PERMISSION_DENIED');
    }

    const fileAsDir = (await runSearch({ directory: fixture.files.readmeTxt })).result;
    expect(fileAsDir.ok).toBe(false);
    expect(fileAsDir.error?.code).toBe('PLUGIN_FAILED');
    expect(fileAsDir.message).toContain('不是目录');

    const missing = (await runSearch({ directory: path.join(fixture.root, 'does-not-exist') })).result;
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_FAILED');
  });

  it('skips missing/non-directory authorized roots with a warning and deduplicates overlapping roots', async () => {
    const { context, logger } = createTestContext({
      authorizedDirs: [fixture.root, fixture.missingRoot, fixture.files.readmeTxt, fixture.dirs.docs],
    });
    const result = await fileSearchPlugin.execute('search_files', { query: 'report' }, context);
    const data = searchData(result);
    expect(data.total).toBe(1);
    expect(namesOf(data.files)).toEqual(['report.docx']);

    const warnings = logger.warn.mock.calls.map((call) => call[0]);
    expect(warnings).toEqual(expect.arrayContaining(['跳过不可用的授权目录', '跳过非目录的授权路径']));
  });

  it('never follows symlinks during recursive search and blocks symlinked directory arguments escaping the root', async () => {
    const escapeDirLink = path.join(fixture.root, 'escape-dir-link');
    const escapeFileLink = path.join(fixture.root, 'escape-file-link.txt');
    const aliasNotesLink = path.join(fixture.root, 'alias-notes');
    const dirLinkCreated = await tryCreateDirLink(fixture.outsideRoot, escapeDirLink);
    if (!dirLinkCreated) return; // 环境不支持符号链接时跳过
    const fileLinkCreated = await tryCreateFileLink(fixture.files.outsideLeak, escapeFileLink);
    const internalLinkCreated = await tryCreateDirLink(fixture.dirs.notes, aliasNotesLink);

    try {
      // 普通搜索不跟随任何符号链接，也不会泄漏外部 leak.txt
      const leak = searchData((await runSearch({ query: 'leak' })).result);
      expect(leak.total).toBe(0);

      // 内部别名链接不被递归跟随，不会产生重复结果
      const viaAlias = searchData((await runSearch({ query: 'a.md' })).result);
      expect(viaAlias.total).toBe(1);
      expect(viaAlias.files[0]?.path).toBe(fixture.files.aMd);

      // 通过符号链接显式指定目录：真实路径已在授权根之外，必须拒绝
      const escaped = (await runSearch({ directory: escapeDirLink })).result;
      expect(escaped.ok).toBe(false);
      expect(escaped.error?.code).toBe('PERMISSION_DENIED');

      // 指向授权根内部的符号链接目录允许浏览并解析到真实路径
      if (internalLinkCreated) {
        const internal = searchData((await runSearch({ directory: aliasNotesLink })).result);
        expect(namesOf(internal.files)).toEqual(['b.pdf', 'a.md']);
        expect(internal.files.every((file) => file.path.startsWith(fixture.dirs.notes))).toBe(true);
      }

      if (fileLinkCreated) {
        const escapedFile = (await runSearch({ directory: escapeFileLink })).result;
        expect(escapedFile.ok).toBe(false);
        expect(escapedFile.error?.code).toBe('PERMISSION_DENIED');
      }
    } finally {
      await unlink(escapeDirLink).catch(() => undefined);
      await unlink(escapeFileLink).catch(() => undefined);
      if (internalLinkCreated) await unlink(aliasNotesLink).catch(() => undefined);
    }
  });
});

describe('search_files limits and truncation', () => {
  it('returns the first 20 results by default and reports truncation', async () => {
    const { result } = await runSearch({}, [manyRoot]);
    const data = searchData(result);
    expect(data.total).toBe(205);
    expect(data.files).toHaveLength(20);
    expect(data.truncated).toBe(true);
    expect(result.message).toBe('找到 205 个匹配文件（仅展示前 20 条）');
    expect(result.state).toEqual({ state: 'success', emotion: 'neutral' });
    expect(result.cardType).toBe('file-list');
    for (const file of data.files) {
      expect(file.extension).toBe('txt');
      expect(file.isDirectory).toBe(false);
    }
  });

  it('honors explicit limits and clamps to 1..100', async () => {
    const five = (await runSearch({ limit: 5 }, [manyRoot])).result;
    const fiveData = searchData(five);
    expect(fiveData.files).toHaveLength(5);
    expect(fiveData.total).toBe(205);
    expect(fiveData.truncated).toBe(true);
    expect(five.message).toBe('找到 205 个匹配文件（仅展示前 5 条）');

    const hundred = searchData((await runSearch({ limit: 100 }, [manyRoot])).result);
    expect(hundred.files).toHaveLength(100);
    expect(hundred.truncated).toBe(true);

    const tooMany = searchData((await runSearch({ limit: 500 }, [manyRoot])).result);
    expect(tooMany.files).toHaveLength(100);
    expect(tooMany.truncated).toBe(true);

    const zero = searchData((await runSearch({ limit: 0 }, [manyRoot])).result);
    expect(zero.files).toHaveLength(1);

    const negative = searchData((await runSearch({ limit: -5 }, [manyRoot])).result);
    expect(negative.files).toHaveLength(1);

    const noTruncation = (await runSearch({ limit: 205 }, [manyRoot])).result;
    expect(searchData(noTruncation).files).toHaveLength(100);

    const exact = (await runSearch({ limit: 3 }, [fixture.root])).result;
    const exactData = searchData(exact);
    expect(exactData.files).toHaveLength(3);
    expect(exactData.total).toBe(10);
    expect(exact.message).toBe('找到 10 个匹配文件（仅展示前 3 条）');
  });

  it('uses plugin settings maxResults as fallback and lets limit win', async () => {
    const fromSetting = (await runSearch({}, [manyRoot], { maxResults: 3 })).result;
    const settingData = searchData(fromSetting);
    expect(settingData.files).toHaveLength(3);
    expect(fromSetting.message).toBe('找到 205 个匹配文件（仅展示前 3 条）');

    const limitWins = searchData((await runSearch({ limit: 7 }, [manyRoot], { maxResults: 3 })).result);
    expect(limitWins.files).toHaveLength(7);

    const clampedHigh = searchData((await runSearch({}, [manyRoot], { maxResults: 1000 })).result);
    expect(clampedHigh.files).toHaveLength(100);

    const clampedLow = searchData((await runSearch({}, [manyRoot], { maxResults: 0 })).result);
    expect(clampedLow.files).toHaveLength(1);

    const invalidSetting = searchData((await runSearch({}, [manyRoot], { maxResults: 'lots' })).result);
    expect(invalidSetting.files).toHaveLength(20);

    const numericStringSetting = searchData((await runSearch({}, [manyRoot], { maxResults: '4' })).result);
    expect(numericStringSetting.files).toHaveLength(4);
  });

  it('does not mark truncated when results fit within the limit', async () => {
    const result = (await runSearch({ query: 'report' })).result;
    const data = searchData(result);
    expect(data.total).toBe(1);
    expect(data.files).toHaveLength(1);
    expect(data.truncated).toBe(false);
    expect(result.message).toBe('找到 1 个匹配文件');
  });
});
