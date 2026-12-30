import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultAppSettings } from '@deskbuddy/core';
import type {
  PluginContext,
  PluginHostServices,
  TodoData,
  TodoItem,
  TodoListData,
} from '@deskbuddy/types';
import todoPluginDefault, { todoPlugin } from '../src/index';
import pluginJson from '../plugin.json';

let tempRoot = '';
let todoDir = '';
let currentNow = 1_700_000_000_000;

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
      notesDir: join(base, 'notes'),
      todoDir,
      memoryDir: join(base, 'memory'),
      logsDir: join(base, 'logs'),
    },
    now: () => currentNow,
    ...overrides,
  };
}

function makeContext(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    pluginId: 'todo',
    pluginSettings: {},
    appSettings: createDefaultAppSettings(),
    authorizedDirs: [],
    services: makeServices(),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...overrides,
  };
}

async function readItems(): Promise<TodoItem[]> {
  const text = await readFile(join(todoDir, 'items.json'), 'utf8');
  return JSON.parse(text) as TodoItem[];
}

async function createTodo(
  ctx: PluginContext,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<TodoItem> {
  const result = await todoPlugin.execute('create_todo', { text, ...extra }, ctx);
  expect(result.ok).toBe(true);
  return (result.data as TodoData).item as TodoItem;
}

beforeEach(async () => {
  currentNow = 1_700_000_000_000;
  tempRoot = await mkdtemp(join(tmpdir(), 'deskbuddy-todo-'));
  todoDir = join(tempRoot, 'todo');
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

describe('todo plugin manifest', () => {
  it('exports plugin and default and matches plugin.json', () => {
    expect(todoPluginDefault).toBe(todoPlugin);
    expect(todoPlugin.manifest).toEqual(pluginJson);
    expect(todoPlugin.manifest.id).toBe('todo');
    expect(todoPlugin.manifest.name).toBe('待办');
    expect(todoPlugin.manifest.version).toBe('0.1.0');
    expect(todoPlugin.manifest.permissions).toEqual(['fs:write']);
    expect(todoPlugin.manifest.cards).toEqual(['todo', 'todo-list']);
    expect(todoPlugin.manifest.tools.map((tool) => tool.name)).toEqual([
      'create_todo',
      'list_todos',
      'complete_todo',
      'delete_todo',
    ]);
  });
});

describe('create_todo', () => {
  it('creates an item, persists the JSON array and returns TodoData', async () => {
    currentNow = 1_700_000_100_000;
    const ctx = makeContext();
    const result = await todoPlugin.execute(
      'create_todo',
      { text: '  买牛奶  ', dueAt: 1_700_000_200_000 },
      ctx,
    );

    expect(result.ok).toBe(true);
    expect(result.tool).toBe('create_todo');
    expect(result.cardType).toBe('todo');
    expect(result.state).toEqual({ state: 'success', emotion: 'happy' });
    expect(result.message).toBe('已记下待办：买牛奶');

    const data = result.data as TodoData;
    expect(data.todoId).toMatch(/^todo_[a-zA-Z0-9]{8}$/);
    expect(data.item).toEqual({
      id: data.todoId,
      text: '买牛奶',
      dueAt: 1_700_000_200_000,
      done: false,
      createdAt: currentNow,
      updatedAt: currentNow,
    });

    const persisted = await readItems();
    expect(Array.isArray(persisted)).toBe(true);
    expect(persisted).toEqual([data.item]);
    expect(await readdir(todoDir)).toEqual(['items.json']);
  });

  it('omits dueAt when not provided and truncates long text in the message', async () => {
    const ctx = makeContext();
    const longText = '待'.repeat(40);
    const result = await todoPlugin.execute('create_todo', { text: longText }, ctx);
    expect(result.ok).toBe(true);
    const data = result.data as TodoData;
    const item = data.item as TodoItem;
    expect(Object.prototype.hasOwnProperty.call(item, 'dueAt')).toBe(false);
    expect(item.text).toBe(longText);
    expect(result.message).toBe(`已记下待办：${'待'.repeat(30)}`);
  });

  it('generates unique ids for multiple items', async () => {
    const ctx = makeContext();
    const first = await createTodo(ctx, '一');
    const second = await createTodo(ctx, '二');
    expect(first.id).not.toBe(second.id);
    expect(await readItems()).toHaveLength(2);
  });

  it('rejects empty text and invalid dueAt', async () => {
    const ctx = makeContext();
    for (const text of ['', '   ', undefined, 123]) {
      const result = await todoPlugin.execute('create_todo', { text }, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.message).toBe('待办内容不能为空');
    }
    for (const dueAt of ['2024-01-01', 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await todoPlugin.execute('create_todo', { text: '合法', dueAt }, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('PLUGIN_PARAM_INVALID');
      expect(result.message).toBe('截止时间不合法');
    }
    await expect(stat(todoDir)).rejects.toThrow();
  });

  it('maps filesystem failures to PLUGIN_FAILED', async () => {
    const fileAsDir = join(tempRoot, 'not-a-dir');
    await writeFile(fileAsDir, 'x', 'utf8');
    const ctx = makeContext({
      services: makeServices({
        paths: {
          userDataDir: tempRoot,
          notesDir: join(tempRoot, 'notes'),
          todoDir: fileAsDir,
          memoryDir: join(tempRoot, 'memory'),
          logsDir: join(tempRoot, 'logs'),
        },
      }),
    });
    const result = await todoPlugin.execute('create_todo', { text: '内容' }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('PLUGIN_FAILED');
  });
});

describe('list_todos', () => {
  async function seed(ctx: PluginContext): Promise<Record<string, TodoItem>> {
    currentNow = 1_000;
    const a = await createTodo(ctx, 'A', { dueAt: 5_000 });
    currentNow = 4_000;
    const b = await createTodo(ctx, 'B');
    currentNow = 1_000;
    const c = await createTodo(ctx, 'C', { dueAt: 6_000 });
    const d = await createTodo(ctx, 'D', { dueAt: 1_000 });
    currentNow = 7_000;
    const completed = await todoPlugin.execute('complete_todo', { todoId: d.id }, ctx);
    expect(completed.ok).toBe(true);
    return { a, b, c, d };
  }

  it('sorts undone first, then dueAt/createdAt desc and reports counts', async () => {
    const ctx = makeContext();
    await seed(ctx);

    const all = await todoPlugin.execute('list_todos', {}, ctx);
    expect(all.ok).toBe(true);
    expect(all.tool).toBe('list_todos');
    expect(all.cardType).toBe('todo-list');
    expect(all.state).toEqual({ state: 'success', emotion: 'neutral' });
    const allData = all.data as TodoListData;
    expect(allData.items.map((item) => item.text)).toEqual(['C', 'A', 'B', 'D']);
    expect(allData.items.find((item) => item.text === 'D')?.done).toBe(true);
    expect(all.message).toBe('共有 4 条待办，3 条未完成');
  });

  it('filters out done items when includeDone is false', async () => {
    const ctx = makeContext();
    await seed(ctx);

    const open = await todoPlugin.execute('list_todos', { includeDone: false }, ctx);
    expect(open.ok).toBe(true);
    const data = open.data as TodoListData;
    expect(data.items.map((item) => item.text)).toEqual(['C', 'A', 'B']);
    expect(open.message).toBe('共有 3 条待办，3 条未完成');

    const bad = await todoPlugin.execute('list_todos', { includeDone: 'no' }, ctx);
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe('PLUGIN_PARAM_INVALID');
  });

  it('returns empty list when items.json is missing', async () => {
    const result = await todoPlugin.execute('list_todos', {}, makeContext());
    expect(result.ok).toBe(true);
    expect((result.data as TodoListData).items).toEqual([]);
    expect(result.message).toBe('共有 0 条待办，0 条未完成');
  });

  it('tolerates corrupt items.json and filters invalid entries', async () => {
    const ctx = makeContext();
    const file = join(todoDir, 'items.json');
    await mkdir(todoDir, { recursive: true });

    await writeFile(file, '{broken json', 'utf8');
    let result = await todoPlugin.execute('list_todos', {}, ctx);
    expect(result.ok).toBe(true);
    expect((result.data as TodoListData).items).toEqual([]);

    await writeFile(file, JSON.stringify({ items: [{ id: 'x' }] }), 'utf8');
    result = await todoPlugin.execute('list_todos', {}, ctx);
    expect((result.data as TodoListData).items).toEqual([]);

    const valid: TodoItem = {
      id: 'todo_valid',
      text: '有效',
      done: false,
      createdAt: 10,
      updatedAt: 10,
    };
    await writeFile(
      file,
      JSON.stringify([valid, { id: 'bad' }, 42, null, { ...valid, done: 'yes' }]),
      'utf8',
    );
    result = await todoPlugin.execute('list_todos', {}, ctx);
    expect((result.data as TodoListData).items).toEqual([valid]);

    // 损坏文件不影响后续写入
    await writeFile(file, 'not-json', 'utf8');
    const created = await todoPlugin.execute('create_todo', { text: '新待办' }, ctx);
    expect(created.ok).toBe(true);
    expect(await readItems()).toHaveLength(1);
  });
});

describe('complete_todo and delete_todo', () => {
  it('marks done, reopens with done=false and updates updatedAt', async () => {
    const ctx = makeContext();
    currentNow = 1_000;
    const item = await createTodo(ctx, '任务', { dueAt: 9_000 });

    currentNow = 2_000;
    const completed = await todoPlugin.execute('complete_todo', { todoId: item.id }, ctx);
    expect(completed.ok).toBe(true);
    expect(completed.cardType).toBe('todo');
    expect(completed.state).toEqual({ state: 'success', emotion: 'happy' });
    expect(completed.message).toBe('待办已完成');
    const completedData = completed.data as TodoData;
    expect(completedData.todoId).toBe(item.id);
    expect(completedData.item).toEqual({
      ...item,
      done: true,
      updatedAt: 2_000,
    });
    expect((await readItems())[0]?.done).toBe(true);

    currentNow = 3_000;
    const reopened = await todoPlugin.execute(
      'complete_todo',
      { todoId: item.id, done: false },
      ctx,
    );
    expect(reopened.ok).toBe(true);
    expect(reopened.message).toBe('已恢复为未完成');
    expect((reopened.data as TodoData).item).toEqual({
      ...item,
      done: false,
      updatedAt: 3_000,
    });
    expect((await readItems())[0]?.done).toBe(false);
  });

  it('returns PLUGIN_PARAM_INVALID when todo is missing or args are invalid', async () => {
    const ctx = makeContext();
    const missing = await todoPlugin.execute('complete_todo', { todoId: 'todo_nope' }, ctx);
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(missing.error?.retriable).toBe(false);
    expect(missing.message).toBe('未找到该待办');

    const emptyId = await todoPlugin.execute('complete_todo', { todoId: '  ' }, ctx);
    expect(emptyId.error?.code).toBe('PLUGIN_PARAM_INVALID');

    const item = await createTodo(ctx, '任务');
    const badDone = await todoPlugin.execute(
      'complete_todo',
      { todoId: item.id, done: 'yes' },
      ctx,
    );
    expect(badDone.error?.code).toBe('PLUGIN_PARAM_INVALID');
  });

  it('deletes a todo and persists the remaining array', async () => {
    const ctx = makeContext();
    const first = await createTodo(ctx, '保留');
    const second = await createTodo(ctx, '删除');

    const result = await todoPlugin.execute('delete_todo', { todoId: second.id }, ctx);
    expect(result.ok).toBe(true);
    expect(result.tool).toBe('delete_todo');
    expect(result.data).toEqual({ todoId: second.id, deleted: true });
    expect(result.message).toBe('已删除待办');
    expect(result.cardType).toBe('todo-list');
    expect(result.state).toEqual({ state: 'success', emotion: 'neutral' });
    expect((await readItems()).map((item) => item.id)).toEqual([first.id]);

    const missing = await todoPlugin.execute('delete_todo', { todoId: second.id }, ctx);
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(missing.message).toBe('未找到该待办');
  });
});

describe('common guards', () => {
  it('returns PLUGIN_PARAM_INVALID for unknown tools and non-object args', async () => {
    const ctx = makeContext();
    const unknown = await todoPlugin.execute('clear_todos', {}, ctx);
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe('PLUGIN_PARAM_INVALID');
    expect(unknown.tool).toBe('clear_todos');

    const badArgs = await todoPlugin.execute('list_todos', 42, ctx);
    expect(badArgs.ok).toBe(false);
    expect(badArgs.error?.code).toBe('PLUGIN_PARAM_INVALID');
  });

  it('returns CHAT_CANCELLED when signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = makeContext({ signal: controller.signal });
    for (const [tool, args] of [
      ['create_todo', { text: '内容' }],
      ['list_todos', {}],
      ['complete_todo', { todoId: 'todo_x' }],
      ['delete_todo', { todoId: 'todo_x' }],
    ] as const) {
      const result = await todoPlugin.execute(tool, args, ctx);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('CHAT_CANCELLED');
    }
    await expect(stat(todoDir)).rejects.toThrow();
  });
});
