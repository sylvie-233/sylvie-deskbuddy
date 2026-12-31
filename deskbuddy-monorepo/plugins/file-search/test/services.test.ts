import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FileSearchError,
  buildFileMeta,
  clampSearchLimit,
  compareDirectoryEntries,
  listAuthorizedRoots,
  listDirectoryEntries,
  resolveSearchLimit,
  searchFilesInDirs,
} from '../src';
import { MAX_SEARCH_DEPTH, MAX_SEARCH_LIMIT, MIN_SEARCH_LIMIT } from '../src';
import { createDepthRoot, createMainFixture, createManyRoot, type MainFixture } from './helpers';

let fixture: MainFixture;
let manyRoot: string;
let depthRoot: string;

beforeAll(async () => {
  fixture = await createMainFixture();
  manyRoot = await createManyRoot(fixture.base, 30);
  depthRoot = await createDepthRoot(fixture.base);
});

afterAll(async () => {
  await fixture.cleanup();
});

async function captureError(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('预期操作抛出异常，但实际成功返回');
}

describe('searchFilesInDirs service', () => {
  it('honors custom maxScannedEntries and reports a partial scan', async () => {
    const result = await searchFilesInDirs([manyRoot], {}, 100, { maxScannedEntries: 5 });
    expect(result.total).toBeLessThanOrEqual(5);
    expect(result.total).toBeGreaterThan(0);
    expect(result.files.length).toBe(result.total);
  });

  it('respects the default depth limit and allows overriding maxDepth', async () => {
    const defaultDepth = await searchFilesInDirs([depthRoot], {}, 100);
    expect(defaultDepth.files.map((file) => file.name)).toEqual(['ok-depth.txt']);
    expect(defaultDepth.total).toBe(1);

    const deeper = await searchFilesInDirs([depthRoot], {}, 100, { maxDepth: 13 });
    expect(deeper.files.map((file) => file.name).sort()).toEqual(['ok-depth.txt', 'too-deep.txt']);
  });

  it('skips missing roots and deduplicates overlapping roots', async () => {
    const warnings: string[] = [];
    const result = await searchFilesInDirs([fixture.root, fixture.missingRoot, fixture.dirs.notes], {}, 100, {
      logger: { info: () => undefined, warn: (message) => warnings.push(String(message)), error: () => undefined },
    });
    expect(result.total).toBe(10);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('throws a CHAT_CANCELLED FileSearchError when aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const searchError = await captureError(() =>
      searchFilesInDirs([fixture.root], {}, 20, { signal: controller.signal }),
    );
    expect(searchError).toBeInstanceOf(FileSearchError);
    expect((searchError as FileSearchError).code).toBe('CHAT_CANCELLED');
    expect((searchError as FileSearchError).retriable).toBe(false);

    const listError = await captureError(() => listDirectoryEntries(fixture.root, { signal: controller.signal }));
    expect(listError).toBeInstanceOf(FileSearchError);
    expect((listError as FileSearchError).code).toBe('CHAT_CANCELLED');

    const rootsError = await captureError(() =>
      listAuthorizedRoots([fixture.root], { signal: controller.signal }),
    );
    expect(rootsError).toBeInstanceOf(FileSearchError);
    expect((rootsError as FileSearchError).code).toBe('CHAT_CANCELLED');
  });

  it('maps a missing directory to PLUGIN_FAILED when listing directly', async () => {
    const error = await captureError(() => listDirectoryEntries(fixture.missingRoot));
    expect(error).toBeInstanceOf(FileSearchError);
    expect((error as FileSearchError).code).toBe('PLUGIN_FAILED');
    expect((error as FileSearchError).retriable).toBe(true);
  });

  it('clamps the limit inside the service itself', async () => {
    const low = await searchFilesInDirs([manyRoot], {}, 0);
    expect(low.files.length).toBe(1);
    expect(low.total).toBe(30);
    expect(low.truncated).toBe(true);

    const high = await searchFilesInDirs([manyRoot], {}, 999);
    expect(high.files.length).toBe(30);
    expect(high.truncated).toBe(false);
  });

  it('stops traversal at the configured depth constant', async () => {
    expect(MAX_SEARCH_DEPTH).toBe(12);
  });

  it('prunes nested roots before scanning so they do not consume extra budget', async () => {
    const result = await searchFilesInDirs([fixture.root, fixture.dirs.docs], {}, 100, {
      maxScannedEntries: 30,
    });
    expect(result.total).toBe(10);
  });

  it('shares the scan budget across multiple roots instead of starving later roots', async () => {
    const result = await searchFilesInDirs([manyRoot, fixture.root], {}, 100, {
      maxScannedEntries: 20,
    });
    expect(result.files.some((file) => file.path.startsWith(manyRoot))).toBe(true);
    expect(result.files.some((file) => file.path.startsWith(fixture.root))).toBe(true);
  });
});

describe('search limit helpers', () => {
  it('clamps values to 1..100 and falls back to 20 for non-finite input', () => {
    expect(MIN_SEARCH_LIMIT).toBe(1);
    expect(MAX_SEARCH_LIMIT).toBe(100);
    expect(clampSearchLimit(0)).toBe(1);
    expect(clampSearchLimit(-10)).toBe(1);
    expect(clampSearchLimit(1)).toBe(1);
    expect(clampSearchLimit(20.9)).toBe(20);
    expect(clampSearchLimit(100)).toBe(100);
    expect(clampSearchLimit(101)).toBe(100);
    expect(clampSearchLimit(Number.NaN)).toBe(20);
    expect(clampSearchLimit(Number.POSITIVE_INFINITY)).toBe(20);
  });

  it('prefers args.limit over plugin settings and parses numeric string settings', () => {
    expect(resolveSearchLimit(undefined, undefined)).toBe(20);
    expect(resolveSearchLimit(7, { maxResults: 3 })).toBe(7);
    expect(resolveSearchLimit(undefined, { maxResults: 3 })).toBe(3);
    expect(resolveSearchLimit(undefined, { maxResults: '4' })).toBe(4);
    expect(resolveSearchLimit(undefined, { maxResults: 0 })).toBe(1);
    expect(resolveSearchLimit(undefined, { maxResults: 500 })).toBe(100);
    expect(resolveSearchLimit(undefined, { maxResults: 'lots' })).toBe(20);
    expect(resolveSearchLimit(0, { maxResults: 3 })).toBe(1);
  });
});

describe('directory helpers', () => {
  it('builds FileMeta with normalized extensions and defaults', () => {
    expect(buildFileMeta('README.TXT', '/tmp/README.TXT', { size: 6, mtimeMs: 123 }, false)).toEqual({
      name: 'README.TXT',
      path: '/tmp/README.TXT',
      extension: 'txt',
      size: 6,
      modifiedAt: 123,
      isDirectory: false,
    });
    expect(buildFileMeta('docs', '/tmp/docs', { size: 0, mtimeMs: 456 }, true)).toEqual({
      name: 'docs',
      path: '/tmp/docs',
      extension: '',
      size: 0,
      modifiedAt: 456,
      isDirectory: true,
    });
    expect(buildFileMeta('.env', '/tmp/.env', { size: 1, mtimeMs: Number.NaN }, false)).toMatchObject({
      extension: '',
      modifiedAt: 0,
    });
  });

  it('sorts directories first and names case-insensitively', () => {
    const entries = [
      buildFileMeta('zeta.txt', '/tmp/zeta.txt', { size: 1, mtimeMs: 1 }, false),
      buildFileMeta('docs', '/tmp/docs', { size: 0, mtimeMs: 1 }, true),
      buildFileMeta('Alpha.txt', '/tmp/Alpha.txt', { size: 1, mtimeMs: 1 }, false),
      buildFileMeta('notes', '/tmp/notes', { size: 0, mtimeMs: 1 }, true),
    ];
    entries.sort(compareDirectoryEntries);
    expect(entries.map((entry) => entry.name)).toEqual(['docs', 'notes', 'Alpha.txt', 'zeta.txt']);
  });

  it('includes only existing directory roots and keeps them sorted', async () => {
    const listing = await listAuthorizedRoots([
      fixture.secondRoot,
      fixture.root,
      fixture.missingRoot,
      fixture.files.readmeTxt,
    ]);
    expect(listing.path).toBe('');
    expect(listing.total).toBe(2);
    expect(listing.truncated).toBe(false);
    expect(listing.entries.every((entry) => entry.isDirectory)).toBe(true);
    expect(listing.entries.map((entry) => entry.name)).toEqual(
      [fixture.root, fixture.secondRoot].map((dir) => dir.split(/[\\/]/).pop()).sort((a, b) => (a ?? '').localeCompare(b ?? '', 'en', { sensitivity: 'base' })),
    );
    expect(listing.path).toBe('');

    const pruned = await listAuthorizedRoots([fixture.root, fixture.dirs.docs]);
    expect(pruned.total).toBe(1);
    expect(pruned.entries[0]?.path).toBe(fixture.root);

    const specialRoot = path.join(fixture.root, 'AppData');
    const withSpecial = await listAuthorizedRoots([fixture.root, specialRoot, fixture.dirs.docs]);
    expect(withSpecial.total).toBe(2);
    expect(withSpecial.entries.map((entry) => entry.path)).toContain(specialRoot);
  });
});
