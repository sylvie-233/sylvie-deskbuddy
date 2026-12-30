import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { validatePluginResult } from '@deskbuddy/core';
import type { OpenPathData, PluginResult } from '@deskbuddy/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileSearchPlugin, NO_AUTHORIZED_DIRS_MESSAGE } from '../src';
import {
  createMainFixture,
  createTestContext,
  tryCreateDirLink,
  tryCreateFileLink,
  type MainFixture,
} from './helpers';

let fixture: MainFixture;

beforeAll(async () => {
  fixture = await createMainFixture();
});

afterAll(async () => {
  await fixture.cleanup();
});

function openData(result: PluginResult): OpenPathData {
  expect(result.ok).toBe(true);
  expect(validatePluginResult(result)).toEqual([]);
  return result.data as OpenPathData;
}

describe('open_file', () => {
  it('opens a validated file using its real path and returns a happy success result', async () => {
    const { context, openFile, openFolder } = createTestContext({ authorizedDirs: [fixture.root] });
    const result = await fileSearchPlugin.execute('open_file', { path: fixture.files.aMd }, context);
    expect(result).toEqual({
      ok: true,
      tool: 'open_file',
      data: { opened: true },
      message: '已为你打开文件「a.md」',
      cardType: 'file-open',
      state: { state: 'success', emotion: 'happy' },
    });
    expect(openData(result)).toEqual({ opened: true });
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(openFile).toHaveBeenCalledWith(fixture.files.aMd);
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('resolves dot segments and forward slashes before opening', async () => {
    const { context, openFile } = createTestContext({ authorizedDirs: [fixture.root] });
    const dotted = path.join(fixture.dirs.notes, '..', 'docs', 'report.docx');
    const result = await fileSearchPlugin.execute('open_file', { path: dotted }, context);
    expect(openData(result)).toEqual({ opened: true });
    expect(result.message).toBe('已为你打开文件「report.docx」');
    expect(openFile).toHaveBeenLastCalledWith(fixture.files.reportDocx);

    const slashed = fixture.files.bPdf.replace(/\\/g, '/');
    const viaSlashes = await fileSearchPlugin.execute('open_file', { path: slashed }, context);
    expect(openData(viaSlashes)).toEqual({ opened: true });
    expect(openFile).toHaveBeenLastCalledWith(fixture.files.bPdf);
  });

  it('rejects directories, missing files, hidden/system files and outside paths', async () => {
    const { context, openFile } = createTestContext({ authorizedDirs: [fixture.root] });

    const dirResult = await fileSearchPlugin.execute('open_file', { path: fixture.dirs.notes }, context);
    expect(dirResult.ok).toBe(false);
    expect(dirResult.tool).toBe('open_file');
    expect(dirResult.data).toBeNull();
    expect(dirResult.error?.code).toBe('PLUGIN_FAILED');
    expect(dirResult.message).toContain('不是文件');

    const missing = await fileSearchPlugin.execute(
      'open_file',
      { path: path.join(fixture.root, 'missing-file.txt') },
      context,
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_FAILED');

    const denied = [
      fixture.files.outsideLeak,
      path.join(fixture.root, '..', 'outside', 'leak.txt'),
      '../outside/leak.txt',
      path.join(fixture.root, '.hidden', 'secret.txt'),
      fixture.files.envFile,
      fixture.files.appDataSystem,
    ];
    for (const target of denied) {
      const result = await fileSearchPlugin.execute('open_file', { path: target }, context);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PERMISSION_DENIED');
      expect(result.error?.retriable).toBe(false);
      expect(result.data).toBeNull();
      expect(validatePluginResult(result)).toEqual([]);
    }
    expect(openFile).not.toHaveBeenCalled();
  });

  it('returns PLUGIN_FAILED when the host cannot open the file', async () => {
    const { context, openFile } = createTestContext({
      authorizedDirs: [fixture.root],
      openFile: async () => false,
    });
    const result = await fileSearchPlugin.execute('open_file', { path: fixture.files.aMd }, context);
    expect(result).toEqual({
      ok: false,
      tool: 'open_file',
      data: null,
      message: '无法打开文件',
      error: { code: 'PLUGIN_FAILED', message: '无法打开文件', retriable: true },
    });
    expect(openFile).toHaveBeenCalledWith(fixture.files.aMd);
    expect(validatePluginResult(result)).toEqual([]);

    const throwing = createTestContext({
      authorizedDirs: [fixture.root],
      openFile: async () => {
        throw new Error('shell failed');
      },
    });
    const thrownResult = await fileSearchPlugin.execute('open_file', { path: fixture.files.aMd }, throwing.context);
    expect(thrownResult.ok).toBe(false);
    expect(thrownResult.error?.code).toBe('PLUGIN_FAILED');
    expect(thrownResult.message).toBe('无法打开文件');
    expect(throwing.logger.error).toHaveBeenCalled();
  });

  it('returns NO_AUTHORIZED_DIRS_MESSAGE when nothing is authorized', async () => {
    const { context, openFile } = createTestContext({ authorizedDirs: [] });
    const result = await fileSearchPlugin.execute('open_file', { path: fixture.files.aMd }, context);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('PERMISSION_DENIED');
    expect(result.error?.message).toBe(NO_AUTHORIZED_DIRS_MESSAGE);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('allows an internal symlink to a file and passes the resolved real path to the host', async () => {
    const link = path.join(fixture.root, 'internal-a-link.md');
    const created = await tryCreateFileLink(fixture.files.aMd, link);
    if (!created) return; // 无权限创建文件符号链接时跳过
    try {
      const { context, openFile } = createTestContext({ authorizedDirs: [fixture.root] });
      const result = await fileSearchPlugin.execute('open_file', { path: link }, context);
      expect(openData(result)).toEqual({ opened: true });
      expect(openFile).toHaveBeenCalledWith(fixture.files.aMd);
      expect(result.message).toBe('已为你打开文件「a.md」');
    } finally {
      await unlink(link).catch(() => undefined);
    }
  });

  it('rejects a symlink escaping the authorized root', async () => {
    const escapeLink = path.join(fixture.root, 'escape-open-link.txt');
    const created = await tryCreateFileLink(fixture.files.outsideLeak, escapeLink);
    if (!created) return;
    try {
      const { context, openFile } = createTestContext({ authorizedDirs: [fixture.root] });
      const result = await fileSearchPlugin.execute('open_file', { path: escapeLink }, context);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PERMISSION_DENIED');
      expect(openFile).not.toHaveBeenCalled();
    } finally {
      await unlink(escapeLink).catch(() => undefined);
    }
  });
});

describe('open_folder', () => {
  it('opens a directory path directly', async () => {
    const { context, openFolder, openFile } = createTestContext({ authorizedDirs: [fixture.root] });
    const result = await fileSearchPlugin.execute('open_folder', { path: fixture.dirs.notes }, context);
    expect(result).toEqual({
      ok: true,
      tool: 'open_folder',
      data: { opened: true },
      message: '已在文件管理器中打开所在目录',
      state: { state: 'success', emotion: 'neutral' },
    });
    expect(openData(result)).toEqual({ opened: true });
    expect(openFolder).toHaveBeenCalledWith(fixture.dirs.notes);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('opens the containing directory for a file path', async () => {
    const { context, openFolder } = createTestContext({ authorizedDirs: [fixture.root] });
    const nested = await fileSearchPlugin.execute('open_folder', { path: fixture.files.deepNote }, context);
    expect(openData(nested)).toEqual({ opened: true });
    expect(openFolder).toHaveBeenLastCalledWith(fixture.dirs.nested);

    const rootFile = await fileSearchPlugin.execute('open_folder', { path: fixture.files.aMd }, context);
    expect(openData(rootFile)).toEqual({ opened: true });
    expect(openFolder).toHaveBeenLastCalledWith(fixture.dirs.notes);

    const rootItself = await fileSearchPlugin.execute('open_folder', { path: fixture.root }, context);
    expect(openData(rootItself)).toEqual({ opened: true });
    expect(openFolder).toHaveBeenLastCalledWith(fixture.root);
  });

  it('rejects outside, traversal, hidden and missing paths', async () => {
    const { context, openFolder } = createTestContext({ authorizedDirs: [fixture.root] });

    const denied = [
      fixture.outsideRoot,
      fixture.files.outsideLeak,
      path.join(fixture.root, '..', 'outside'),
      '../outside',
      path.join(fixture.root, '.hidden'),
      path.join(fixture.root, '.hidden', 'secret.txt'),
      path.join(fixture.root, 'AppData'),
    ];
    for (const target of denied) {
      const result = await fileSearchPlugin.execute('open_folder', { path: target }, context);
      expect(result.ok).toBe(false);
      expect(result.tool).toBe('open_folder');
      expect(result.data).toBeNull();
      expect(result.error?.code).toBe('PERMISSION_DENIED');
      expect(result.error?.retriable).toBe(false);
    }

    const missing = await fileSearchPlugin.execute(
      'open_folder',
      { path: path.join(fixture.root, 'missing-dir') },
      context,
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_FAILED');
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('returns PLUGIN_FAILED when the host cannot open the folder', async () => {
    const { context } = createTestContext({
      authorizedDirs: [fixture.root],
      openFolder: async () => false,
    });
    const result = await fileSearchPlugin.execute('open_folder', { path: fixture.dirs.notes }, context);
    expect(result).toEqual({
      ok: false,
      tool: 'open_folder',
      data: null,
      message: '无法打开所在目录',
      error: { code: 'PLUGIN_FAILED', message: '无法打开所在目录', retriable: true },
    });
    expect(validatePluginResult(result)).toEqual([]);

    const throwing = createTestContext({
      authorizedDirs: [fixture.root],
      openFolder: async () => {
        throw new Error('explorer failed');
      },
    });
    const thrownResult = await fileSearchPlugin.execute('open_folder', { path: fixture.dirs.notes }, throwing.context);
    expect(thrownResult.ok).toBe(false);
    expect(thrownResult.error?.code).toBe('PLUGIN_FAILED');
    expect(throwing.logger.error).toHaveBeenCalled();
  });

  it('returns NO_AUTHORIZED_DIRS_MESSAGE when nothing is authorized', async () => {
    const { context, openFolder } = createTestContext({ authorizedDirs: [] });
    const result = await fileSearchPlugin.execute('open_folder', { path: fixture.root }, context);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('PERMISSION_DENIED');
    expect(result.error?.message).toBe(NO_AUTHORIZED_DIRS_MESSAGE);
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('resolves internal directory links and rejects escaping or hidden link targets', async () => {
    const aliasLink = path.join(fixture.root, 'open-alias-notes');
    const escapeLink = path.join(fixture.root, 'open-escape-dir');
    const hiddenLink = path.join(fixture.root, 'open-hidden-link');
    const aliasCreated = await tryCreateDirLink(fixture.dirs.notes, aliasLink);
    const escapeCreated = await tryCreateDirLink(fixture.outsideRoot, escapeLink);
    if (!aliasCreated || !escapeCreated) return;
    const hiddenCreated = await tryCreateDirLink(path.join(fixture.root, '.hidden'), hiddenLink);

    try {
      const { context, openFolder } = createTestContext({ authorizedDirs: [fixture.root] });

      const aliasResult = await fileSearchPlugin.execute('open_folder', { path: aliasLink }, context);
      expect(openData(aliasResult)).toEqual({ opened: true });
      expect(openFolder).toHaveBeenLastCalledWith(fixture.dirs.notes);

      const escapeResult = await fileSearchPlugin.execute('open_folder', { path: escapeLink }, context);
      expect(escapeResult.ok).toBe(false);
      expect(escapeResult.error?.code).toBe('PERMISSION_DENIED');

      if (hiddenCreated) {
        const hiddenResult = await fileSearchPlugin.execute('open_folder', { path: hiddenLink }, context);
        expect(hiddenResult.ok).toBe(false);
        expect(hiddenResult.error?.code).toBe('PERMISSION_DENIED');
      }
      expect(openFolder).toHaveBeenCalledTimes(1);
    } finally {
      await unlink(aliasLink).catch(() => undefined);
      await unlink(escapeLink).catch(() => undefined);
      await unlink(hiddenLink).catch(() => undefined);
    }
  });
});
