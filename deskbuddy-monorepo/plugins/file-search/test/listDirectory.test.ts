import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { validatePluginResult } from '@deskbuddy/core';
import type { DirectoryListingData, FileMeta, PluginResult } from '@deskbuddy/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileSearchPlugin } from '../src';
import {
  TIMES,
  createMainFixture,
  createManyRoot,
  createTestContext,
  tryCreateDirLink,
  type MainFixture,
} from './helpers';

let fixture: MainFixture;
let manyRoot: string;

beforeAll(async () => {
  fixture = await createMainFixture();
  manyRoot = await createManyRoot(fixture.base, 205);
});

afterAll(async () => {
  await fixture.cleanup();
});

function listingData(result: PluginResult): DirectoryListingData {
  expect(result.ok).toBe(true);
  expect(result.tool).toBe('list_directory');
  expect(validatePluginResult(result)).toEqual([]);
  return result.data as DirectoryListingData;
}

function names(entries: FileMeta[]): string[] {
  return entries.map((entry) => entry.name);
}

describe('list_directory', () => {
  it('lists root children with directories first and names ascending', async () => {
    const { context } = createTestContext({ authorizedDirs: [fixture.root] });
    const result = await fileSearchPlugin.execute('list_directory', { path: fixture.root }, context);
    const data = listingData(result);
    expect(data.path).toBe(fixture.root);
    expect(data.total).toBe(7);
    expect(data.truncated).toBe(false);
    expect(data.entries).toHaveLength(7);
    expect(names(data.entries)).toEqual(['docs', 'node_modules', 'notes', 'big.bin', 'empty.txt', 'image.png', 'README.TXT']);

    const dirs = data.entries.filter((entry) => entry.isDirectory);
    expect(names(dirs)).toEqual(['docs', 'node_modules', 'notes']);
    const files = data.entries.filter((entry) => !entry.isDirectory);
    expect(names(files)).toEqual(['big.bin', 'empty.txt', 'image.png', 'README.TXT']);
    // 目录全部排在文件之前
    const firstFileIndex = data.entries.findIndex((entry) => !entry.isDirectory);
    expect(data.entries.slice(firstFileIndex).every((entry) => !entry.isDirectory)).toBe(true);

    for (const entry of data.entries) {
      expect(entry.path).toBe(path.join(fixture.root, entry.name));
      if (entry.isDirectory) {
        expect(entry.extension).toBe('');
      } else {
        expect(entry.extension).toBe(path.extname(entry.name).slice(1).toLowerCase());
      }
    }

    const empty = data.entries.find((entry) => entry.name === 'empty.txt');
    expect(empty).toMatchObject({ extension: 'txt', size: 0, modifiedAt: TIMES.sep, isDirectory: false });
    const docs = data.entries.find((entry) => entry.name === 'docs');
    expect(docs?.isDirectory).toBe(true);
    expect(docs?.extension).toBe('');

    expect(result.message).toBe('目录下共有 7 项');
    expect(result.cardType).toBe('directory-list');
    expect(result.state).toEqual({ state: 'success', emotion: 'neutral' });
  });

  it('lists a subdirectory and skips hidden files inside it', async () => {
    const { context } = createTestContext({ authorizedDirs: [fixture.root] });
    const result = await fileSearchPlugin.execute('list_directory', { path: fixture.dirs.notes }, context);
    const data = listingData(result);
    expect(data.path).toBe(fixture.dirs.notes);
    expect(data.total).toBe(2);
    expect(data.truncated).toBe(false);
    expect(names(data.entries)).toEqual(['a.md', 'b.pdf']);
    expect(data.entries.map((entry) => entry.path)).toEqual([fixture.files.aMd, fixture.files.bPdf]);
    expect(data.entries[0]).toMatchObject({
      extension: 'md',
      size: 11,
      modifiedAt: TIMES.jan,
      isDirectory: false,
    });
    expect(result.message).toBe('目录下共有 2 项');
  });

  it('lists nested directories before files in subdirectories', async () => {
    const { context } = createTestContext({ authorizedDirs: [fixture.root] });
    const docs = listingData(
      await fileSearchPlugin.execute('list_directory', { path: fixture.dirs.docs }, context),
    );
    expect(names(docs.entries)).toEqual(['nested', 'Q1 Budget.xlsx', 'report.docx']);
    expect(docs.entries[0]?.isDirectory).toBe(true);
    expect(docs.total).toBe(3);

    const nested = listingData(
      await fileSearchPlugin.execute('list_directory', { path: fixture.dirs.nested }, context),
    );
    expect(names(nested.entries)).toEqual(['deep-note.txt']);
    expect(nested.entries[0]?.modifiedAt).toBe(TIMES.jun);
  });

  it('returns authorized roots when path is omitted', async () => {
    const { context, logger } = createTestContext({
      authorizedDirs: [fixture.root, fixture.secondRoot, fixture.missingRoot, fixture.root],
    });
    const result = await fileSearchPlugin.execute('list_directory', {}, context);
    const data = listingData(result);
    expect(data.path).toBe('');
    expect(data.total).toBe(2);
    expect(data.truncated).toBe(false);
    expect(names(data.entries)).toEqual([path.basename(fixture.root), path.basename(fixture.secondRoot)]);
    expect(data.entries.every((entry) => entry.isDirectory && entry.extension === '')).toBe(true);
    expect(data.entries.map((entry) => entry.path)).toEqual([fixture.root, fixture.secondRoot]);
    expect(result.message).toBe('目录下共有 2 项');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('treats a whitespace path like an omitted path', async () => {
    const { context } = createTestContext({ authorizedDirs: [fixture.secondRoot] });
    const data = listingData(await fileSearchPlugin.execute('list_directory', { path: '   ' }, context));
    expect(data.path).toBe('');
    expect(data.total).toBe(1);
    expect(names(data.entries)).toEqual([path.basename(fixture.secondRoot)]);
  });

  it('caps listings at 200 entries while reporting the full total', async () => {
    const { context } = createTestContext({ authorizedDirs: [manyRoot] });
    const result = await fileSearchPlugin.execute('list_directory', { path: manyRoot }, context);
    const data = listingData(result);
    expect(data.total).toBe(205);
    expect(data.entries).toHaveLength(200);
    expect(data.truncated).toBe(true);
    expect(data.entries[0]?.name).toBe('file-001.txt');
    expect(data.entries[199]?.name).toBe('file-200.txt');
    expect(result.message).toBe('目录下共有 205 项');
  });

  it('rejects outside, traversal, hidden/system, file and missing paths', async () => {
    const { context } = createTestContext({ authorizedDirs: [fixture.root] });

    const deniedPaths = [
      fixture.outsideRoot,
      path.join(fixture.root, '..', 'outside'),
      '../outside',
      path.join(fixture.root, '.hidden'),
      path.join(fixture.root, 'AppData'),
    ];
    for (const target of deniedPaths) {
      const result = await fileSearchPlugin.execute('list_directory', { path: target }, context);
      expect(result.ok).toBe(false);
      expect(result.tool).toBe('list_directory');
      expect(result.data).toBeNull();
      expect(result.error?.code).toBe('PERMISSION_DENIED');
      expect(result.error?.retriable).toBe(false);
    }

    const fileResult = await fileSearchPlugin.execute('list_directory', { path: fixture.files.readmeTxt }, context);
    expect(fileResult.ok).toBe(false);
    expect(fileResult.error?.code).toBe('PLUGIN_FAILED');
    expect(fileResult.message).toContain('不是目录');

    const missing = await fileSearchPlugin.execute(
      'list_directory',
      { path: path.join(fixture.root, 'no-such-dir') },
      context,
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_FAILED');
  });

  it('skips symlinks when listing and blocks symlink escapes and hidden-link targets', async () => {
    const escapeLink = path.join(fixture.root, 'escape-list-link');
    const hiddenLink = path.join(fixture.root, 'innocent-hidden-link');
    const aliasLink = path.join(fixture.root, 'alias-list-notes');
    const escapeCreated = await tryCreateDirLink(fixture.outsideRoot, escapeLink);
    if (!escapeCreated) return;
    const hiddenCreated = await tryCreateDirLink(path.join(fixture.root, '.hidden'), hiddenLink);
    const aliasCreated = await tryCreateDirLink(fixture.dirs.notes, aliasLink);

    try {
      const { context } = createTestContext({ authorizedDirs: [fixture.root] });
      const rootListing = listingData(
        await fileSearchPlugin.execute('list_directory', { path: fixture.root }, context),
      );
      expect(rootListing.total).toBe(7);
      expect(names(rootListing.entries)).not.toContain('escape-list-link');
      expect(names(rootListing.entries)).not.toContain('innocent-hidden-link');
      expect(names(rootListing.entries)).not.toContain('alias-list-notes');

      const escaped = await fileSearchPlugin.execute('list_directory', { path: escapeLink }, context);
      expect(escaped.ok).toBe(false);
      expect(escaped.error?.code).toBe('PERMISSION_DENIED');

      if (hiddenCreated) {
        const hiddenTarget = await fileSearchPlugin.execute('list_directory', { path: hiddenLink }, context);
        expect(hiddenTarget.ok).toBe(false);
        expect(hiddenTarget.error?.code).toBe('PERMISSION_DENIED');
      }

      if (aliasCreated) {
        const alias = listingData(await fileSearchPlugin.execute('list_directory', { path: aliasLink }, context));
        expect(names(alias.entries)).toEqual(['a.md', 'b.pdf']);
        expect(alias.entries.every((entry) => entry.path.startsWith(fixture.dirs.notes))).toBe(true);
      }
    } finally {
      await unlink(escapeLink).catch(() => undefined);
      await unlink(hiddenLink).catch(() => undefined);
      await unlink(aliasLink).catch(() => undefined);
    }
  });
});
