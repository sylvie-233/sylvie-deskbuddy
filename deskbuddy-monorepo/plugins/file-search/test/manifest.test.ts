import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePluginResult } from '@deskbuddy/core';
import { afterEach, describe, expect, it } from 'vitest';
import fileSearchDefault, {
  NO_AUTHORIZED_DIRS_MESSAGE,
  fileSearchManifest,
  fileSearchPlugin,
  listDirectoryEntries,
  searchFilesInDirs,
} from '../src';
import { createTestContext } from './helpers';

const cleanupList: string[] = [];

afterEach(async () => {
  while (cleanupList.length > 0) {
    const dir = cleanupList.pop();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

async function makeTinyRoot(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'deskbuddy-fs-manifest-')));
  cleanupList.push(dir);
  await writeFile(path.join(dir, 'tiny-note.md'), 'tiny');
  return dir;
}

describe('manifest and plugin.json', () => {
  it('exports the runtime plugin as named and default export', () => {
    expect(fileSearchDefault).toBe(fileSearchPlugin);
    expect(typeof fileSearchPlugin.execute).toBe('function');
    expect(fileSearchPlugin.manifest).toEqual(fileSearchManifest);
  });

  it('declares the expected manifest fields and tools', () => {
    expect(fileSearchManifest.id).toBe('file-search');
    expect(fileSearchManifest.name).toBe('文件检索');
    expect(fileSearchManifest.version).toBe('0.1.0');
    expect(fileSearchManifest.description.length).toBeGreaterThan(0);
    expect(fileSearchManifest.permissions).toEqual(['fs:read', 'fs:open-external']);
    expect(fileSearchManifest.cards).toEqual(['file-list', 'directory-list', 'file-open']);
    expect(fileSearchManifest.hooks).toEqual({});
    expect(fileSearchManifest.entry).toBe('./src/index.ts');
    expect(fileSearchManifest.settings).toEqual([
      { key: 'maxResults', label: '单次最多返回', type: 'number', default: 20 },
    ]);
    expect(fileSearchManifest.tools.map((tool) => tool.name)).toEqual([
      'search_files',
      'list_directory',
      'open_file',
      'open_folder',
    ]);

    for (const tool of fileSearchManifest.tools) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.parameters.type).toBe('object');
      expect(tool.parameters.additionalProperties).toBe(false);
    }
  });

  it('exposes the documented search_files parameter schema', () => {
    const tool = fileSearchManifest.tools.find((item) => item.name === 'search_files');
    expect(tool).toBeDefined();
    const props = tool?.parameters.properties ?? {};
    expect(Object.keys(props).sort()).toEqual(
      ['directory', 'extensions', 'limit', 'query', 'sizeRange', 'sort', 'timeRange'].sort(),
    );
    expect(props.sort?.enum).toEqual(['modified_desc', 'modified_asc', 'name_asc', 'size_desc']);
    expect(props.timeRange?.additionalProperties).toBe(false);
    expect(props.sizeRange?.additionalProperties).toBe(false);
    expect(props.extensions?.items?.type).toBe('string');
    expect(tool?.parameters.required).toBeUndefined();

    const openFile = fileSearchManifest.tools.find((item) => item.name === 'open_file');
    expect(openFile?.parameters.required).toEqual(['path']);
    const listDir = fileSearchManifest.tools.find((item) => item.name === 'list_directory');
    expect(listDir?.parameters.required).toBeUndefined();
  });

  it('keeps plugin.json in sync with the runtime manifest', async () => {
    const pluginJsonPath = fileURLToPath(new URL('../plugin.json', import.meta.url));
    const parsed: unknown = JSON.parse(await readFile(pluginJsonPath, 'utf8'));
    expect(parsed).toEqual(fileSearchManifest);
  });
});

describe('plugin execution basics', () => {
  it('returns PLUGIN_PARAM_INVALID for an unknown tool', async () => {
    const { context } = createTestContext({ authorizedDirs: [] });
    const result = await fileSearchPlugin.execute('delete_file', {}, context);
    expect(result.ok).toBe(false);
    expect(result.tool).toBe('delete_file');
    expect(result.data).toBeNull();
    expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(result.error?.retriable).toBe(false);
    expect(result.message).toContain('未知工具');
    expect(validatePluginResult(result)).toEqual([]);
  });

  it('validates tool args with the JSON schema', async () => {
    const { context } = createTestContext({ authorizedDirs: [] });

    const badLimit = await fileSearchPlugin.execute('search_files', { limit: 'ten' }, context);
    expect(badLimit.ok).toBe(false);
    expect(badLimit.tool).toBe('search_files');
    expect(badLimit.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(badLimit.data).toBeNull();

    const extraField = await fileSearchPlugin.execute('search_files', { unknown: true }, context);
    expect(extraField.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const missingPath = await fileSearchPlugin.execute('open_file', {}, context);
    expect(missingPath.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const badListPath = await fileSearchPlugin.execute('list_directory', { path: 123 }, context);
    expect(badListPath.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const missingArgs = await fileSearchPlugin.execute('list_directory', undefined, context);
    expect(missingArgs.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const badNestedRange = await fileSearchPlugin.execute(
      'search_files',
      { timeRange: { from: 1, extra: 2 } },
      context,
    );
    expect(badNestedRange.error?.code).toBe('PLUGIN_PARAM_INVALID');
  });

  it('returns the exact PERMISSION_DENIED error when no directories are authorized', async () => {
    const { context } = createTestContext({ authorizedDirs: [] });
    const result = await fileSearchPlugin.execute('search_files', {}, context);
    expect(result).toEqual({
      ok: false,
      tool: 'search_files',
      data: null,
      message: NO_AUTHORIZED_DIRS_MESSAGE,
      error: {
        code: 'PERMISSION_DENIED',
        message: NO_AUTHORIZED_DIRS_MESSAGE,
        retriable: false,
      },
    });
    expect(validatePluginResult(result)).toEqual([]);

    const openResult = await fileSearchPlugin.execute('open_file', { path: '/tmp/none.txt' }, context);
    expect(openResult.ok).toBe(false);
    expect(openResult.error?.code).toBe('PERMISSION_DENIED');
    expect(openResult.error?.message).toBe(NO_AUTHORIZED_DIRS_MESSAGE);

    const listProvided = await fileSearchPlugin.execute('list_directory', { path: '/tmp' }, context);
    expect(listProvided.ok).toBe(false);
    expect(listProvided.error?.code).toBe('PERMISSION_DENIED');
  });

  it('lists no entries for omitted path when no directories are authorized', async () => {
    const { context } = createTestContext({ authorizedDirs: [] });
    const result = await fileSearchPlugin.execute('list_directory', {}, context);
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ entries: [], path: '', total: 0, truncated: false });
    expect(result.message).toBe('目录下共有 0 项');
  });

  it('falls back to services.getAuthorizedDirs when context.authorizedDirs is absent', async () => {
    const root = await makeTinyRoot();
    const { context, getAuthorizedDirs } = createTestContext({
      omitAuthorizedDirs: true,
      getAuthorizedDirs: () => [root],
    });
    const result = await fileSearchPlugin.execute('search_files', { query: 'tiny' }, context);
    expect(getAuthorizedDirs).toHaveBeenCalled();
    expect(result.ok).toBe(true);
    const data = result.data as { total: number; files: { name: string }[] };
    expect(data.total).toBe(1);
    expect(data.files[0]?.name).toBe('tiny-note.md');
  });

  it('respects an explicitly empty context.authorizedDirs without falling back to services', async () => {
    const root = await makeTinyRoot();
    const { context, getAuthorizedDirs } = createTestContext({
      authorizedDirs: [],
      getAuthorizedDirs: () => [root],
    });
    const result = await fileSearchPlugin.execute('search_files', {}, context);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('PERMISSION_DENIED');
    expect(result.error?.message).toBe(NO_AUTHORIZED_DIRS_MESSAGE);
    expect(getAuthorizedDirs).not.toHaveBeenCalled();
  });

  it('returns CHAT_CANCELLED for an aborted signal before doing any work', async () => {
    const controller = new AbortController();
    controller.abort();
    const { context, openFile, openFolder } = createTestContext({
      authorizedDirs: ['C:/nonexistent-root-for-test'],
      signal: controller.signal,
    });

    for (const [tool, args] of [
      ['search_files', {}],
      ['list_directory', {}],
      ['open_file', { path: 'C:/nonexistent-root-for-test/a.txt' }],
      ['open_folder', { path: 'C:/nonexistent-root-for-test' }],
    ] as const) {
      const result = await fileSearchPlugin.execute(tool, args, context);
      expect(result.ok).toBe(false);
      expect(result.tool).toBe(tool);
      expect(result.data).toBeNull();
      expect(result.error?.code).toBe('CHAT_CANCELLED');
      expect(result.error?.retriable).toBe(false);
      expect(validatePluginResult(result)).toEqual([]);
    }
    expect(openFile).not.toHaveBeenCalled();
    expect(openFolder).not.toHaveBeenCalled();
  });

  it('returns CHAT_CANCELLED when search is aborted inside the service', async () => {
    const root = await makeTinyRoot();
    const controller = new AbortController();
    controller.abort();
    await expect(searchFilesInDirs([root], {}, 20, { signal: controller.signal })).rejects.toMatchObject({
      code: 'CHAT_CANCELLED',
    });
    const { context } = createTestContext({ authorizedDirs: [root] });
    const result = await fileSearchPlugin.execute('search_files', {}, { ...context, signal: controller.signal });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('CHAT_CANCELLED');
    expect(result.tool).toBe('search_files');
  });

  it('exports helper services from the package root', () => {
    expect(typeof searchFilesInDirs).toBe('function');
    expect(typeof listDirectoryEntries).toBe('function');
  });
});
