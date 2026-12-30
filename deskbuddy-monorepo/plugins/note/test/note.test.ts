import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultAppSettings } from '@deskbuddy/core';
import type { NoteData, NoteListData, PluginContext, PluginHostServices } from '@deskbuddy/types';
import notePluginDefault, { notePlugin } from '../src/index';
import pluginJson from '../plugin.json';

let tempRoot = '';
let notesDir = '';

function makeServices(overrides: Partial<PluginHostServices> = {}): PluginHostServices {
  const base = join(tempRoot, 'userData');
  return {
    getAppSettings: () => createDefaultAppSettings(),
    getAuthorizedDirs: () => [],
    openFile: async () => true,
    openFolder: async () => true,
    summarize: async () => '',
    suggestPetState: () => undefined,
    confirm: async () => ({ approved: true }),
    memory: {
      remember: async () => {
        throw new Error('not used');
      },
      recall: async () => [],
      forget: async () => false,
      list: async () => [],
      clear: async () => 0,
    },
    paths: {
      userDataDir: base,
      notesDir,
      todoDir: join(base, 'todo'),
      memoryDir: join(base, 'memory'),
      logsDir: join(base, 'logs'),
    },
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

function makeContext(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    pluginId: 'note',
    pluginSettings: {},
    appSettings: createDefaultAppSettings(),
    authorizedDirs: [],
    services: makeServices(),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...overrides,
  };
}

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'deskbuddy-note-'));
  notesDir = join(tempRoot, 'notes');
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

describe('note plugin manifest', () => {
  it('exports plugin and default and matches plugin.json', () => {
    expect(notePluginDefault).toBe(notePlugin);
    expect(notePlugin.manifest).toEqual(pluginJson);
    expect(notePlugin.manifest.id).toBe('note');
    expect(notePlugin.manifest.name).toBe('笔记');
    expect(notePlugin.manifest.version).toBe('0.1.0');
    expect(notePlugin.manifest.permissions).toEqual(['fs:write']);
    expect(notePlugin.manifest.cards).toEqual(['note', 'note-list']);
    expect(notePlugin.manifest.tools.map((tool) => tool.name)).toEqual(['create_note', 'list_notes']);
    expect(notePlugin.manifest.entry).toBe('./src/index.ts');
  });
});

describe('create_note', () => {
  it('derives title from the first non-empty line and writes heading + content', async () => {
    const ctx = makeContext();
    const result = await notePlugin.execute(
      'create_note',
      { content: '第一行标题\n第二行内容' },
      ctx,
    );

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('create_note');
    expect(result.cardType).toBe('note');
    expect(result.state).toEqual({ state: 'success', emotion: 'happy' });
    const data = result.data as NoteData;
    expect(data.title).toBe('第一行标题');
    expect(data.notePath).toBe(join(notesDir, '第一行标题.md'));
    expect(result.message).toBe('已把《第一行标题》保存为本地笔记');
    expect(await readFile(data.notePath, 'utf8')).toBe(
      '# 第一行标题\n\n第一行标题\n第二行内容\n',
    );
  });

  it('limits derived title to 30 characters', async () => {
    const longLine = '甲'.repeat(40);
    const result = await notePlugin.execute('create_note', { content: `${longLine}\n正文` }, makeContext());
    expect(result.ok).toBe(true);
    const data = result.data as NoteData;
    expect(data.title).toBe('甲'.repeat(30));
    expect(data.notePath).toBe(join(notesDir, `${'甲'.repeat(30)}.md`));
  });

  it('uses explicit title and folder, trimming whitespace', async () => {
    const result = await notePlugin.execute(
      'create_note',
      { title: '  周报  ', content: '## 内容\n- 完成 A', folder: ' 工作 ' },
      makeContext(),
    );

    expect(result.ok).toBe(true);
    const data = result.data as NoteData;
    expect(data.title).toBe('周报');
    expect(data.notePath).toBe(join(notesDir, '工作', '周报.md'));
    expect(result.message).toBe('已把《周报》保存为本地笔记');
    const text = await readFile(data.notePath, 'utf8');
    expect(text).toBe('# 周报\n\n## 内容\n- 完成 A\n');
  });

  it('keeps existing heading when content already starts with "# "', async () => {
    const result = await notePlugin.execute(
      'create_note',
      { title: '文件名标题', content: '# 自定义标题\n\n正文' },
      makeContext(),
    );

    expect(result.ok).toBe(true);
    const data = result.data as NoteData;
    expect(data.notePath).toBe(join(notesDir, '文件名标题.md'));
    const text = await readFile(data.notePath, 'utf8');
    expect(text).toBe('# 自定义标题\n\n正文\n');
    expect(text.startsWith('# 文件名标题')).toBe(false);
  });

  it('rejects empty content', async () => {
    const ctx = makeContext();
    for (const content of ['', '   \n\t ', undefined, 123]) {
      const result = await notePlugin.execute('create_note', { content }, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.message).toBe('笔记内容不能为空');
      expect(result.data).toBeNull();
    }
  });

  it('appends -2 / -3 suffixes to avoid overwriting existing notes', async () => {
    const ctx = makeContext();
    const first = await notePlugin.execute('create_note', { title: '重复', content: '第一篇' }, ctx);
    const second = await notePlugin.execute('create_note', { title: '重复', content: '第二篇' }, ctx);
    const third = await notePlugin.execute('create_note', { title: '重复', content: '第三篇' }, ctx);

    expect(first.ok && second.ok && third.ok).toBe(true);
    const p1 = (first.data as NoteData).notePath;
    const p2 = (second.data as NoteData).notePath;
    const p3 = (third.data as NoteData).notePath;
    expect(p1).toBe(join(notesDir, '重复.md'));
    expect(p2).toBe(join(notesDir, '重复-2.md'));
    expect(p3).toBe(join(notesDir, '重复-3.md'));
    expect(await readFile(p1, 'utf8')).toContain('第一篇');
    expect(await readFile(p2, 'utf8')).toContain('第二篇');
    expect(await readFile(p3, 'utf8')).toContain('第三篇');
  });

  it('rejects illegal folder names', async () => {
    const ctx = makeContext();
    const illegal = ['a/b', 'a\\b', '..', '.', 'a..b', 'bad\u0001name', 'CON', 123];
    for (const folder of illegal) {
      const result = await notePlugin.execute(
        'create_note',
        { title: '合法标题', content: '内容', folder },
        ctx,
      );
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.message).toBe('文件夹名称不合法');
    }
  });

  it('sanitizes traversal titles and always writes inside notesDir', async () => {
    const ctx = makeContext();
    const traversal = await notePlugin.execute(
      'create_note',
      { title: '../../逃逸/文件\\名', content: '内容' },
      ctx,
    );
    expect(traversal.ok).toBe(true);
    const data = traversal.data as NoteData;
    const rel = relative(notesDir, data.notePath);
    expect(rel.startsWith('..')).toBe(false);
    expect(data.notePath).toBe(join(notesDir, '逃逸文件名.md'));
    expect(dirname(data.notePath)).toBe(notesDir);
    expect((await stat(data.notePath)).isFile()).toBe(true);

    const fallback = await notePlugin.execute('create_note', { title: '..', content: '内容' }, ctx);
    expect(fallback.ok).toBe(true);
    const fallbackData = fallback.data as NoteData;
    expect(fallbackData.title).toBe('note');
    expect(fallbackData.notePath).toBe(join(notesDir, 'note.md'));
  });

  it('maps filesystem failures to PLUGIN_FAILED', async () => {
    const fileAsDir = join(tempRoot, 'not-a-dir');
    await writeFile(fileAsDir, 'x', 'utf8');
    const ctx = makeContext({
      services: makeServices({
        paths: {
          userDataDir: tempRoot,
          notesDir: fileAsDir,
          todoDir: join(tempRoot, 'todo'),
          memoryDir: join(tempRoot, 'memory'),
          logsDir: join(tempRoot, 'logs'),
        },
      }),
    });
    const result = await notePlugin.execute('create_note', { content: '内容' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('PLUGIN_FAILED');
  });
});

describe('list_notes', () => {
  async function seed(): Promise<void> {
    await mkdir(join(notesDir, '工作'), { recursive: true });
    await mkdir(join(notesDir, '.hidden'), { recursive: true });
    await mkdir(join(notesDir, 'sub', 'd1', 'd2'), { recursive: true });
    await mkdir(join(notesDir, 'sub', 'd1', 'd2', 'd3'), { recursive: true });

    const files: Array<{ path: string; content: string; mtime: number }> = [
      { path: join(notesDir, 'alpha.md'), content: '# Alpha\n正文', mtime: 1000 },
      { path: join(notesDir, 'beta.md'), content: '没有标题的正文', mtime: 3000 },
      { path: join(notesDir, '工作', 'gamma.md'), content: '# Gamma\n内容', mtime: 2000 },
      { path: join(notesDir, 'sub', 'd1', 'd2', 'level3.md'), content: '# Level3', mtime: 2500 },
      { path: join(notesDir, 'sub', 'd1', 'd2', 'd3', 'too-deep.md'), content: '# TooDeep', mtime: 2600 },
      { path: join(notesDir, '.hidden', 'secret.md'), content: '# Secret', mtime: 4000 },
      { path: join(notesDir, '.dot.md'), content: '# Dot', mtime: 4001 },
      { path: join(notesDir, 'readme.txt'), content: '不是笔记', mtime: 5000 },
    ];
    for (const file of files) {
      await writeFile(file.path, file.content, 'utf8');
      await utimes(file.path, file.mtime, file.mtime);
    }
  }

  it('lists markdown files sorted by modifiedAt desc, skipping hidden, non-md and deep files', async () => {
    await seed();
    const result = await notePlugin.execute('list_notes', {}, makeContext());
    expect(result.ok).toBe(true);
    expect(result.tool).toBe('list_notes');
    expect(result.cardType).toBe('note-list');
    expect(result.state).toEqual({ state: 'success', emotion: 'neutral' });
    const data = result.data as NoteListData;

    expect(data.notes.map((note) => note.name)).toEqual(['beta', 'Level3', 'Gamma', 'Alpha']);
    expect(data.notes.map((note) => note.path)).toEqual([
      join(notesDir, 'beta.md'),
      join(notesDir, 'sub', 'd1', 'd2', 'level3.md'),
      join(notesDir, '工作', 'gamma.md'),
      join(notesDir, 'alpha.md'),
    ]);
    for (const note of data.notes) {
      expect(note.size).toBeGreaterThan(0);
      expect(typeof note.modifiedAt).toBe('number');
    }
    expect(result.message).toBe('共有 4 篇本地笔记');
  });

  it('applies limit with default/clamp and reports returned count', async () => {
    await seed();
    const ctx = makeContext();
    const limited = await notePlugin.execute('list_notes', { limit: 2 }, ctx);
    expect(limited.ok).toBe(true);
    const limitedData = limited.data as NoteListData;
    expect(limitedData.notes.map((note) => note.name)).toEqual(['beta', 'Level3']);
    expect(limited.message).toBe('共有 2 篇本地笔记');

    const zero = await notePlugin.execute('list_notes', { limit: 0 }, ctx);
    expect(zero.ok).toBe(true);
    expect((zero.data as NoteListData).notes).toHaveLength(1);
  });

  it('rejects non-numeric or non-finite limit', async () => {
    const ctx = makeContext();
    for (const limit of ['2', Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await notePlugin.execute('list_notes', { limit }, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
    }
  });

  it('returns an empty list when notesDir does not exist', async () => {
    const result = await notePlugin.execute('list_notes', {}, makeContext());
    expect(result.ok).toBe(true);
    expect((result.data as NoteListData).notes).toEqual([]);
    expect(result.message).toBe('共有 0 篇本地笔记');
  });
});

describe('common guards', () => {
  it('returns PLUGIN_PARAM_INVALID for unknown tools and non-object args', async () => {
    const ctx = makeContext();
    const unknown = await notePlugin.execute('delete_note', {}, ctx);
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(unknown.tool).toBe('delete_note');

    const badArgs = await notePlugin.execute('list_notes', 'oops', ctx);
    expect(badArgs.ok).toBe(false);
    expect(badArgs.error?.code).toBe('PLUGIN_PARAM_INVALID');
  });

  it('returns CHAT_CANCELLED when signal is aborted and does not write files', async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = makeContext({ signal: controller.signal });
    const created = await notePlugin.execute('create_note', { content: '内容' }, ctx);
    expect(created.ok).toBe(false);
    expect(created.error?.code).toBe('CHAT_CANCELLED');
    const listed = await notePlugin.execute('list_notes', {}, ctx);
    expect(listed.error?.code).toBe('CHAT_CANCELLED');
    await expect(stat(notesDir)).rejects.toThrow();
  });
});
